/** What a new project gets when its creator does not choose, shared by both create paths. */

export function detectEnvironment(value: string): "live" | "staging" {
  return /(^|[./-])(staging|stage|dev|preview|test|localhost)([./:-]|$)|vercel\.app|netlify\.app|webflow\.io/i.test(value) ? "staging" : "live";
}

/** The project name suggested from a review address, if it reads as one. */
export function nameFromUrl(value: string): string {
  const input = value.trim();
  if (!input) return "";
  try { return new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`).hostname.replace(/^www\./, ""); } catch { return ""; }
}

export function isReviewUrl(value: string): boolean {
  const input = value.trim();
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`);
    return ["http:", "https:"].includes(parsed.protocol) && !!parsed.hostname && !parsed.username && !parsed.password;
  } catch { return false; }
}

/** Why these files cannot become an image or PDF project, or null when they can. */
export function projectFilesError(type: "image" | "pdf", files: File[]): string | null {
  const valid = files.every((file) => type === "pdf"
    ? file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
    : /^image\/(png|jpeg|webp|gif)$/.test(file.type) || /\.(png|jpe?g|webp|gif)$/i.test(file.name));
  if (!valid) return type === "pdf" ? "Choose a valid PDF document." : "Choose PNG, JPG, WebP or GIF images.";
  if (files.some((file) => file.size > 20 * 1024 * 1024)) return "Each file must be smaller than 20 MB.";
  if (type === "pdf" && files.length > 1) return "PDF projects accept one document.";
  if (files.length > 50) return "Image projects accept up to 50 files.";
  return null;
}
