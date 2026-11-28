"use client";

import React, { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";

import { store_id, main_color, supabase, whatsapp } from "@/app/lib/constants";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface OrderOption {
  product_id: number;
  name: string;
  quantity: number;
  selectedAttributes: Record<string, string>;
  price: number;
}

interface ContactInfoProps {
  options: OrderOption[];
  amount?: number; // (unused, kept for compat)
  total_price: number; // cart sum (display only — the server recalculates)
  final_price: number; // after discounts (display only)
  coupon?: string;
  disabled?: boolean;
  isCart?: boolean;
  shipping?: number; // shipping cost
  shippingArea?: string; // selected delivery area
  /** Called when the customer closes the confirmation (use it to clear the cart). */
  onOrderPlaced?: () => void;
}

type FormState = {
  firstName: string;
  lastName: string;
  phoneNumber1: string;
  phoneNumber2: string;
  city: string;
  address: string;
  notes: string;
};

type Confirmation = FormState & {
  orderId: number | string;
  options: OrderOption[];
  total_price: number;
  final_price: number;
};

const initialForm: FormState = {
  firstName: "",
  lastName: "",
  phoneNumber1: "",
  phoneNumber2: "",
  city: "",
  address: "",
  notes: "",
};

// How long we wait for the server before telling the customer something is wrong.
const ORDER_TIMEOUT_MS = 20_000;
// The owner notification is best-effort and must never hold the customer up.
const NOTIFY_TIMEOUT_MS = 8_000;

const formatCurrency = (v: number) => `₪${Number(v).toLocaleString()}`;
// Arabic-Indic (٠-٩) and Persian (۰-۹) digits -> Western digits
const toWesternDigits = (v: string) =>
  v
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0));

const digitsOnly = (v: string) => toWesternDigits(v).replace(/\D/g, "");

const withTimeout = <T,>(work: PromiseLike<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    Promise.resolve(work).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });

// Single-line product summary for the WhatsApp template ({{3}})
const buildOrderSummaryLine = (items: OrderOption[]) =>
  items
    .map((opt) => {
      const attrs =
        Object.keys(opt.selectedAttributes).length > 0
          ? ` (${Object.entries(opt.selectedAttributes)
              .map(([k, v]) => `${k}: ${v}`)
              .join(", ")})`
          : "";
      return `${opt.name} ×${opt.quantity}${attrs}`;
    })
    .join(" | ");

// Fire-and-forget owner notification through the server route. Never throws, never blocks.
const notifyOwner = (phone: string, name: string, details: string) => {
  const clean = (v: string) => String(v).replace(/\r?\n/g, " ").trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), NOTIFY_TIMEOUT_MS);
  fetch("/api/send-whatsapp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      variables: { "1": clean(phone), "2": clean(name), "3": clean(details) },
    }),
    signal: controller.signal,
    keepalive: true,
  })
    .catch(() => {})
    .finally(() => clearTimeout(timer));
};

// A ready-to-send WhatsApp message the customer can open themselves.
const buildWhatsAppLink = (c: Confirmation, isAr: boolean) => {
  const lines = c.options.map(
    (o) =>
      `• ${o.name} ×${o.quantity}` +
      (Object.keys(o.selectedAttributes).length
        ? ` (${Object.entries(o.selectedAttributes)
            .map(([k, v]) => `${k}: ${v}`)
            .join(", ")})`
        : "")
  );
  const text = isAr
    ? [
        `طلب جديد رقم ${c.orderId}`,
        `الاسم: ${c.firstName} ${c.lastName}`.trim(),
        `الهاتف: ${c.phoneNumber1}`,
        `العنوان: ${c.city} - ${c.address}`,
        ...lines,
        `الإجمالي: ${formatCurrency(c.final_price)}`,
      ]
    : [
        `New order #${c.orderId}`,
        `Name: ${c.firstName} ${c.lastName}`.trim(),
        `Phone: ${c.phoneNumber1}`,
        `Address: ${c.city} - ${c.address}`,
        ...lines,
        `Total: ${formatCurrency(c.final_price)}`,
      ];
  const sep = whatsapp.includes("?") ? "&" : "?";
  return `${whatsapp}${sep}text=${encodeURIComponent(text.join("\n"))}`;
};

const ContactInfo: React.FC<ContactInfoProps> = ({
  options,
  coupon,
  disabled = false,
  isCart = false,
  shipping = 0,
  shippingArea = "",
  onOrderPlaced,
}) => {
  const locale = useLocale();
  const t = useTranslations("ContactForm");
  const isRtl = ["ar", "he", "fa", "ur"].includes(locale);
  const dir = isRtl ? "rtl" : "ltr";

  const [submitting, setSubmitting] = useState(false);
  const lockRef = useRef(false);

  const [showForm, setShowForm] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [formData, setFormData] = useState<FormState>(initialForm);

  // Keep the city in sync with the shipping area chosen in the cart
  React.useEffect(() => {
    if (!shippingArea) return;
    setFormData((current) => ({ ...current, city: shippingArea }));
  }, [shippingArea]);

  const onChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    const { name } = e.target;
    const value = name === "phoneNumber1" || name === "phoneNumber2" ? toWesternDigits(e.target.value) : e.target.value;
    setFormData((prev) => ({ ...prev, [name]: value }));
  };

  const errorText = (err: unknown) => {
    const msg = String((err as { message?: string })?.message ?? err ?? "");
    if (msg.includes("timeout") || msg.includes("Failed to fetch") || msg.includes("NetworkError")) {
      return t("errNetwork");
    }
    if (/out_of_stock|variant_not_found|product_not_found/.test(msg)) return t("errStock");
    if (msg.includes("coupon_")) return t("errCoupon");
    if (msg.includes("invalid_city")) return t("errCity");
    if (msg.includes("invalid_customer")) return t("errPhone");
    return t("orderFailed");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || lockRef.current) return;

    const { firstName, lastName, phoneNumber1, phoneNumber2, city, address, notes } = formData;

    if (digitsOnly(phoneNumber1).length < 9) {
      toast.error(t("errPhone"));
      return;
    }
    if (!options?.length) {
      toast.error(t("orderFailed"));
      return;
    }

    lockRef.current = true;
    setSubmitting(true);

    try {
      const customer_name = `${firstName} ${lastName}`.trim();

      // The order is created atomically on the server (Postgres function):
      // prices, shipping, coupon and stock are recalculated there.
      const { data: created, error } = await withTimeout(
        supabase.rpc("create_order", {
          p_store_id: store_id,
          p_customer_name: customer_name,
          p_city: city,
          p_address: address,
          p_phone1: toWesternDigits(phoneNumber1).trim(),
          p_phone2: phoneNumber2 ? toWesternDigits(phoneNumber2).trim() : null,
          p_notes: notes || null,
          p_coupon: coupon || null,
          p_items: options.map((opt) => ({
            product_id: opt.product_id,
            quantity: opt.quantity,
            attributes: opt.selectedAttributes,
          })),
        }),
        ORDER_TIMEOUT_MS
      );
      if (error) throw error;
      if (!created?.order_id) throw new Error("empty_response");

      // Tell the owner in the background — a slow or failing notification
      // must never keep the customer waiting.
      notifyOwner(phoneNumber1, customer_name, buildOrderSummaryLine(options));

      setConfirmation({
        ...formData,
        orderId: created.order_id,
        options,
        total_price: Number(created.total_price),
        final_price: Number(created.final_price),
      });
      setShowForm(false);
      setFormData({ ...initialForm, city: shippingArea });
      if (isCart) {
        try {
          localStorage.removeItem("cart");
        } catch {
          /* ignore */
        }
      }
      toast.success(t("orderSuccess"));
    } catch (err) {
      console.error("Order failed:", (err as { message?: string })?.message ?? err);
      toast.error(errorText(err));
    } finally {
      setSubmitting(false);
      lockRef.current = false;
    }
  };

  const closeConfirmation = () => {
    setConfirmation(null);
    onOrderPlaced?.();
  };

  const fields = ["firstName", "lastName", "phoneNumber1", "phoneNumber2", "city", "address"] as const;

  return (
    <div className="w-full">
      <button
        type="button"
        disabled={disabled}
        onClick={() => {
          if (shippingArea) setFormData((current) => ({ ...current, city: shippingArea }));
          setShowForm(true);
        }}
        className={`w-full px-4 py-2 rounded-3xl text-sm font-semibold transition-all duration-200 ${
          disabled
            ? "bg-gray-400 text-white cursor-not-allowed"
            : "bg-white border hover:text-white"
        }`}
        style={!disabled ? { color: main_color, borderColor: main_color, borderWidth: 1 } : {}}
        onMouseEnter={(e) => {
          if (!disabled) {
            e.currentTarget.style.backgroundColor = String(main_color);
            e.currentTarget.style.color = "white";
          }
        }}
        onMouseLeave={(e) => {
          if (!disabled) {
            e.currentTarget.style.backgroundColor = "white";
            e.currentTarget.style.color = String(main_color);
          }
        }}
      >
        {t("openForm")}
      </button>

      {/* Order form — a real (nested) Radix dialog, so it is positioned and focused correctly */}
      <Dialog open={showForm} onOpenChange={(open) => !submitting && setShowForm(open)}>
        <DialogContent dir={dir} className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-center text-xl">{t("contactInfo")}</DialogTitle>
            <DialogDescription className="sr-only">{t("contactInfo")}</DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="space-y-4" autoComplete="off">
            {fields.map((name) => {
              const isPhone = name.includes("phone");
              return (
                <div key={name}>
                  <label htmlFor={`ci-${name}`} className="block text-sm font-medium text-gray-600 mb-1">
                    {t(name)}
                  </label>
                  <input
                    id={`ci-${name}`}
                    type={isPhone ? "tel" : "text"}
                    name={name}
                    value={formData[name]}
                    onChange={onChange}
                    required={name !== "phoneNumber2"}
                    inputMode={isPhone ? "tel" : "text"}
                    autoComplete="off"
                    autoCorrect="off"
                    spellCheck={false}
                    readOnly={name === "city" && Boolean(shippingArea)}
                    className="w-full px-4 py-2 rounded-xl border border-gray-300 focus:outline-none focus:ring-2 shadow-sm read-only:bg-gray-50"
                    style={{ ["--tw-ring-color" as string]: main_color }}
                  />
                  {name === "city" && shippingArea ? (
                    <p className="mt-1 text-xs text-gray-500">
                      {t("selectedShippingArea")}: {shippingArea} (+{shipping.toLocaleString()} ₪)
                    </p>
                  ) : null}
                </div>
              );
            })}

            <div>
              <label htmlFor="ci-notes" className="block text-sm font-medium text-gray-600 mb-1">
                {t("notes")}
              </label>
              <textarea
                id="ci-notes"
                name="notes"
                value={formData.notes}
                onChange={onChange}
                rows={3}
                autoComplete="off"
                className="w-full px-4 py-2 rounded-xl border border-gray-300 focus:outline-none focus:ring-2 shadow-sm resize-none"
                style={{ ["--tw-ring-color" as string]: main_color }}
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              aria-busy={submitting}
              className="w-full py-2.5 rounded-2xl text-white font-medium transition hover:opacity-90 disabled:opacity-60 disabled:cursor-not-allowed"
              style={{ backgroundColor: main_color }}
            >
              {submitting ? t("processing") : t("submit")}
            </button>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirmation */}
      <Dialog open={Boolean(confirmation)} onOpenChange={(open) => !open && closeConfirmation()}>
        <DialogContent dir={dir} className="max-h-[90vh] overflow-y-auto sm:max-w-md">
          {confirmation && (
            <>
              <DialogHeader>
                <DialogTitle className="text-center text-xl text-green-700">
                  {t("orderSuccess")}
                </DialogTitle>
                <DialogDescription className="text-center">
                  #{confirmation.orderId}
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-2 text-sm text-gray-700">
                <p>
                  <strong>{t("name")}:</strong> {confirmation.firstName} {confirmation.lastName}
                </p>
                <p>
                  <strong>{t("phoneNumber1")}:</strong> {confirmation.phoneNumber1}
                </p>
                {confirmation.phoneNumber2 && (
                  <p>
                    <strong>{t("phoneNumber2")}:</strong> {confirmation.phoneNumber2}
                  </p>
                )}
                <p>
                  <strong>{t("city")}:</strong> {confirmation.city}
                </p>
                <p>
                  <strong>{t("address")}:</strong> {confirmation.address}
                </p>
                <p>
                  <strong>{t("total")}:</strong> {formatCurrency(confirmation.final_price)}
                </p>
                <div>
                  <strong>{t("products")}:</strong>
                  <ul className="list-disc list-inside">
                    {confirmation.options.map((opt, idx) => (
                      <li key={idx} className="mt-1">
                        {opt.name} ×{opt.quantity}
                        {Object.keys(opt.selectedAttributes).length > 0 &&
                          ` (${Object.entries(opt.selectedAttributes)
                            .map(([k, v]) => `${k}: ${v}`)
                            .join(", ")})`}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              <p className="text-xs text-gray-500">{t("orderReceivedNote")}</p>

              <a
                href={buildWhatsAppLink(confirmation, isRtl)}
                target="_blank"
                rel="noopener noreferrer"
                className="block w-full text-center py-2.5 rounded-2xl border text-sm font-medium transition hover:opacity-80"
                style={{ color: main_color, borderColor: main_color }}
              >
                {t("sendViaWhatsApp")}
              </a>
              <button
                type="button"
                onClick={closeConfirmation}
                className="w-full py-2.5 rounded-2xl text-white text-sm font-medium transition hover:opacity-90"
                style={{ backgroundColor: main_color }}
              >
                {t("close")}
              </button>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default ContactInfo;
