export function parseWorkerOrigins(
  value: string | undefined,
  setting: "VLMKIT_ALLOWED_ORIGINS" | "VLMKIT_ALLOWED_RESOURCE_ORIGINS" = "VLMKIT_ALLOWED_ORIGINS",
): ReadonlySet<string> {
  const origins = new Set<string>();
  if (!value?.trim()) {
    if (setting === "VLMKIT_ALLOWED_RESOURCE_ORIGINS") return origins;
    throw new Error("Set VLMKIT_ALLOWED_ORIGINS to the HTTPS origins this Worker should inspect");
  }
  for (const entry of value.split(",")) {
    const url = URL.parse(entry.trim());
    if (!url || url.protocol !== "https:" || url.href !== `${url.origin}/` || url.hostname.includes("*")) {
      throw new Error(`${setting} must contain exact HTTPS origins without credentials, paths, or wildcards`);
    }
    origins.add(url.origin);
  }
  return origins;
}
