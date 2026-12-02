type ManifestActivationScope = {
  project_id: string;
  scope: string;
  required_providers: readonly string[];
  max_staleness_hours: number;
};

export function meetsHockerActivationPolicy(
  manifest: ManifestActivationScope,
  canonicalProviders: readonly string[],
): boolean {
  if (manifest.project_id !== "hocker-one" || !["global", "release"].includes(manifest.scope)) return true;
  if (manifest.max_staleness_hours > 168) return false;
  const required = new Set(manifest.required_providers);
  return required.size === canonicalProviders.length && canonicalProviders.every((provider) => required.has(provider));
}
