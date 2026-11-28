import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

/**
 * Storage keys only accept a limited character set. Names such as
 * "WhatsApp Image 2026-11-06 at 21.45.14 (5).webp" or Arabic file names make
 * the upload fail with "Invalid key". Keep letters/digits/._- and the extension.
 */
export function safeStorageName(name: string): string {
  const dot = name.lastIndexOf(".")
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : ""
  const base = (dot > 0 ? name.slice(0, dot) : name)
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60)
  return `${base || "file"}${ext ? "." + ext : ""}`
}
