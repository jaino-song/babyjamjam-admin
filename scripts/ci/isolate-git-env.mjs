// Importing this module removes git's repository-local variables (GIT_DIR, GIT_WORK_TREE,
// GIT_INDEX_FILE, ...) from process.env. Git hooks set them, and they override a child's cwd,
// so commands meant for a fixture repository would write into that repository instead.
// Import it first in every test file that runs git.
import { execFileSync } from 'node:child_process';

for (const name of execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf8' }).split('\n')) {
  if (name) delete process.env[name];
}
