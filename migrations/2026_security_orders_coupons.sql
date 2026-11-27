-- =====================================================================
-- Wafi store: security hardening, atomic orders, coupon switch
-- Run in Supabase SQL editor. READ THE NOTES AT THE BOTTOM FIRST.
-- Safe to re-run (idempotent).
-- =====================================================================

-- 0) Global switch for the coupon feature (controlled from the dashboard)
ALTER TABLE store ADD COLUMN IF NOT EXISTS coupons_enabled boolean NOT NULL DEFAULT true;

-- 1) Who is admin? EDIT THE EMAIL LIST to match ADMIN_EMAILS / admin_email.
CREATE OR REPLACE FUNCTION public.is_admin() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT lower(coalesce(auth.jwt() ->> 'email', '')) IN ('wafi@matjari.com');
$$;

-- 2) Coupon validation (server side). Returns NULL when invalid.
CREATE OR REPLACE FUNCTION public.validate_coupon(p_store_id int, p_code text, p_subtotal numeric DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE c record; enabled boolean;
BEGIN
  SELECT coalesce(coupons_enabled, true) INTO enabled FROM store WHERE id = p_store_id;
  IF NOT coalesce(enabled, false) THEN RETURN jsonb_build_object('error', 'disabled'); END IF;

  SELECT * INTO c FROM coupons
   WHERE store_id = p_store_id AND upper(code) = upper(trim(p_code)) LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'not_found'); END IF;
  IF NOT coalesce(c.is_active, false) THEN RETURN jsonb_build_object('error', 'inactive'); END IF;
  IF c.valid_until IS NOT NULL AND c.valid_until::date < current_date THEN
    RETURN jsonb_build_object('error', 'expired');
  END IF;
  IF coalesce(c.min_value, 0) > coalesce(p_subtotal, 0) THEN
    RETURN jsonb_build_object('error', 'min_not_met', 'min_value', c.min_value);
  END IF;

  RETURN jsonb_build_object('coupon', jsonb_build_object(
    'id', c.id, 'code', c.code, 'discount_value', c.discount_value, 'min_value', c.min_value,
    'valid_until', c.valid_until, 'store_id', c.store_id, 'is_active', c.is_active));
END $$;

-- 3) Atomic order creation: prices, coupon, shipping and stock are computed HERE,
--    never trusted from the browser.
--    p_items = [{"product_id": 1, "quantity": 2, "attributes": {"Color":"Red"}}]
CREATE OR REPLACE FUNCTION public.create_order(
  p_store_id int, p_customer_name text, p_city text, p_address text,
  p_phone1 text, p_phone2 text, p_notes text, p_coupon text, p_items jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  it jsonb; prod record; var record; attrs jsonb;
  qty int; unit numeric; subtotal numeric := 0; shipping numeric := 0;
  discount numeric := 0; v_total numeric; v_final numeric; cpn jsonb;
  cities jsonb; city_row jsonb; v_order_id bigint; matched_variant_id bigint;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0 THEN
    RAISE EXCEPTION 'empty_order';
  END IF;
  IF length(trim(coalesce(p_customer_name,''))) < 2 OR length(trim(coalesce(p_phone1,''))) < 7 THEN
    RAISE EXCEPTION 'invalid_customer';
  END IF;

  -- Shipping from the store's configured cities (matched by name)
  SELECT s.cities INTO cities FROM store s WHERE s.id = p_store_id;
  IF cities IS NOT NULL AND jsonb_typeof(cities) = 'array' AND jsonb_array_length(cities) > 0 THEN
    SELECT e INTO city_row FROM jsonb_array_elements(cities) e WHERE e ->> 'name' = p_city LIMIT 1;
    IF city_row IS NULL THEN RAISE EXCEPTION 'invalid_city'; END IF;
    shipping := coalesce((city_row ->> 'shipping_cost')::numeric, 0);
  END IF;

  -- First pass: price + validate + lock stock
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    qty := (it ->> 'quantity')::int;
    IF qty IS NULL OR qty < 1 OR qty > 100 THEN RAISE EXCEPTION 'invalid_quantity'; END IF;

    SELECT * INTO prod FROM products
     WHERE id = (it ->> 'product_id')::bigint AND store_id = p_store_id AND deleted_at IS NULL
     FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'product_not_found'; END IF;

    unit := coalesce(prod.new_price, prod.price, 0);
    attrs := coalesce(it -> 'attributes', '{}'::jsonb);
    matched_variant_id := NULL;

    IF attrs <> '{}'::jsonb THEN
      SELECT v.id, v.price_modifier, v.quantity INTO var
        FROM product_variants v
       WHERE v.product_id = prod.id AND v.deleted_at IS NULL
         AND NOT EXISTS (
           SELECT 1 FROM product_variant_items vi
             JOIN attributes a ON a.id = vi.attribute_id
             JOIN attribute_item ai ON ai.id = vi.attribute_item_id
            WHERE vi.variant_id = v.id
              AND lower(coalesce(attrs ->> a.name, '')) <> lower(ai.name))
       LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        unit := unit + coalesce(var.price_modifier, 0);
        IF var.quantity IS NOT NULL AND var.quantity < qty THEN RAISE EXCEPTION 'out_of_stock'; END IF;
      END IF;
    ELSIF prod.quantity IS NOT NULL AND prod.quantity < qty THEN
      RAISE EXCEPTION 'out_of_stock';
    END IF;

    subtotal := subtotal + unit * qty;
  END LOOP;

  -- Coupon (percentage), only when the feature is enabled
  IF p_coupon IS NOT NULL AND trim(p_coupon) <> '' THEN
    cpn := public.validate_coupon(p_store_id, p_coupon, subtotal);
    IF cpn ? 'error' THEN RAISE EXCEPTION 'coupon_%', cpn ->> 'error'; END IF;
    discount := round(subtotal * ((cpn -> 'coupon' ->> 'discount_value')::numeric) / 100, 2);
  END IF;

  v_total := subtotal + shipping;                       -- before discount (same as old client logic)
  v_final := greatest(0, subtotal - discount) + shipping;

  INSERT INTO orders (store_id, customer_name, city, address, phone_number_1, phone_number_2,
                      notes, total_price, final_price, coupon)
  VALUES (p_store_id, trim(p_customer_name), p_city, p_address, trim(p_phone1),
          nullif(trim(coalesce(p_phone2,'')), ''), p_notes, v_total, v_final,
          CASE WHEN discount > 0 THEN upper(trim(p_coupon)) END)
  RETURNING id INTO v_order_id;

  -- Second pass: items + stock decrement (same transaction)
  FOR it IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    qty := (it ->> 'quantity')::int;
    attrs := coalesce(it -> 'attributes', '{}'::jsonb);
    INSERT INTO order_product (order_id, product_id, options, amount)
    VALUES (v_order_id, (it ->> 'product_id')::bigint, attrs, qty);

    IF attrs <> '{}'::jsonb THEN
      UPDATE product_variants v SET quantity = v.quantity - qty
       WHERE v.product_id = (it ->> 'product_id')::bigint AND v.deleted_at IS NULL
         AND v.quantity IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM product_variant_items vi
             JOIN attributes a ON a.id = vi.attribute_id
             JOIN attribute_item ai ON ai.id = vi.attribute_item_id
            WHERE vi.variant_id = v.id
              AND lower(coalesce(attrs ->> a.name, '')) <> lower(ai.name));
    ELSE
      UPDATE products SET quantity = quantity - qty
       WHERE id = (it ->> 'product_id')::bigint AND quantity IS NOT NULL;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('order_id', v_order_id, 'total_price', v_total, 'final_price', v_final,
                            'discount', discount, 'shipping', shipping);
END $$;

-- 4) "My orders" lookup by phone: returns only what the page displays (no notes / second phone)
CREATE OR REPLACE FUNCTION public.lookup_orders(p_store_id int, p_phone text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
DECLARE d text := right(regexp_replace(coalesce(p_phone,''), '\D', '', 'g'), 9);
BEGIN
  IF length(d) < 9 THEN RETURN '[]'::jsonb; END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object(
      'id', o.id, 'created_at', o.created_at, 'status', o.status, 'city', o.city,
      'address', o.address, 'total_price', o.total_price, 'final_price', o.final_price,
      'coupon', o.coupon,
      'products', (SELECT coalesce(jsonb_agg(jsonb_build_object(
          'order_id', op.order_id, 'amount', op.amount,
          'product', jsonb_build_object('id', p.id, 'name', p.name, 'main_image', p.main_image))), '[]'::jsonb)
        FROM order_product op JOIN products p ON p.id = op.product_id WHERE op.order_id = o.id))
      ORDER BY o.created_at DESC)
    FROM orders o
    WHERE o.store_id = p_store_id
      AND (right(regexp_replace(coalesce(o.phone_number_1,''), '\D', '', 'g'), 9) = d
        OR right(regexp_replace(coalesce(o.phone_number_2,''), '\D', '', 'g'), 9) = d)
  ), '[]'::jsonb);
END $$;

GRANT EXECUTE ON FUNCTION public.validate_coupon(int, text, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_order(int, text, text, text, text, text, text, text, jsonb) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lookup_orders(int, text) TO anon, authenticated;

-- 5) Row Level Security
DO $$
DECLARE t text;
BEGIN
  -- Public-read catalog tables, admin-only writes
  FOREACH t IN ARRAY ARRAY['store','products','categories','product_category','product_variants',
    'product_variant_items','attributes','attribute_item','product_attribute','images'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "public read" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "admin write" ON public.%I', t);
    EXECUTE format('CREATE POLICY "public read" ON public.%I FOR SELECT USING (true)', t);
    EXECUTE format('CREATE POLICY "admin write" ON public.%I FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin())', t);
  END LOOP;

  -- Admin-only tables (customers' data, coupons)
  FOREACH t IN ARRAY ARRAY['orders','order_product','coupons'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "admin all" ON public.%I', t);
    EXECUTE format('CREATE POLICY "admin all" ON public.%I FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin())', t);
  END LOOP;

  -- Analytics: visitors may insert, only admin may read
  FOREACH t IN ARRAY ARRAY['visitor_analytics','my-info'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS "anyone insert" ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS "admin read" ON public.%I', t);
    EXECUTE format('CREATE POLICY "anyone insert" ON public.%I FOR INSERT WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY "admin read" ON public.%I FOR SELECT USING (public.is_admin())', t);
  END LOOP;
END $$;

-- Storage bucket: public read, admin-only upload/delete
DROP POLICY IF EXISTS "products-images public read" ON storage.objects;
DROP POLICY IF EXISTS "products-images admin write" ON storage.objects;
CREATE POLICY "products-images public read" ON storage.objects FOR SELECT USING (bucket_id = 'products-images');
CREATE POLICY "products-images admin write" ON storage.objects FOR ALL
  USING (bucket_id = 'products-images' AND public.is_admin())
  WITH CHECK (bucket_id = 'products-images' AND public.is_admin());

-- =====================================================================
-- NOTES
-- * Also in Supabase > Authentication > Providers > Email: DISABLE "Allow new users to sign up".
--   Otherwise anyone can create an account (RLS above already blocks non-admins).
-- * The dashboard analytics RPCs (count_unique_visitors, ...) run as the caller, so they keep working
--   for the logged-in admin. If any is SECURITY DEFINER, nothing changes.
-- * Test on a COPY / staging project first. Schema assumptions: products(new_price, price, quantity,
--   deleted_at, store_id), product_variants(price_modifier, quantity, deleted_at), store.cities jsonb
--   [{name, shipping_cost}], orders/order_product columns as used in the old client code.
-- =====================================================================
