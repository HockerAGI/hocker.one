type InventoryRepository = {
  name: string;
  full_name: string;
  head_sha: string | null;
};

/** A successful list request is not evidence that the required repositories
 * or their default branch revisions were observed. Preserve partial snapshots,
 * but do not grant them verified provider coverage. */
export function assessGithubInventory(
  repositories: readonly InventoryRepository[],
  requiredRepositories: ReadonlySet<string>,
) {
  const missingCore = [...requiredRepositories].filter(
    (name) => repositories.filter((repo) => repo.name === name).length !== 1,
  );
  const unverifiedHeads = repositories
    .filter((repo) => !/^[a-f0-9]{40}$/i.test(repo.head_sha ?? ""))
    .map((repo) => repo.full_name);
  return {
    verified: repositories.length > 0 && missingCore.length === 0 && unverifiedHeads.length === 0,
    missingCore,
    unverifiedHeads,
  };
}
