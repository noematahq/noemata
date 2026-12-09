/**
 * Removes `GIT_*` variables from the environment before Vitest starts test
 * workers.
 *
 * Git exports `GIT_DIR` to a hook that runs in a linked worktree, and `GIT_DIR`
 * takes precedence over a git command's working directory and its `-C` option.
 * Without this filter, a test's `git init` command in a temporary directory
 * can reinitialize the repository being pushed.
 */
export default function setup(): void {
  for (const name of Object.keys(process.env)) {
    if (name.startsWith('GIT_')) {
      delete process.env[name];
    }
  }
}
