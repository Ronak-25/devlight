/** Which commands to suggest for what is typed at the prompt. No DOM: tested without a browser. */

export interface Suggestion {
  /** The whole command; it begins with what is typed. */
  text: string;
  /** Where it is from, or what it does. */
  note: string;
}

export const MAX_SHOWN = 6;

/** Everyday commands, for those not used on this Mac yet: `command|what it does`. */
const COMMON = `git status|What has changed
git add .|Stage every change
git commit -m "|Commit with a message
git push|Send commits
git push -u origin HEAD|Publish this branch
git pull|Get and merge commits
git fetch|Get commits, change nothing
git switch |Go to a branch
git switch -c |Create a branch
git checkout |Go to a branch or file
git checkout -b |Create a branch
git branch|List branches
git merge |Merge a branch into this one
git rebase |Move commits onto a branch
git log --oneline -20|The last 20 commits
git diff|Changes not staged
git diff --staged|Staged changes
git stash|Put changes aside
git stash pop|Bring them back
git restore |Undo changes of a file
git clone |Copy a repository
git remote -v|Where it is pushed to
npm install|Install packages
npm run dev|Start the dev server
npm run build|Build
npm test|Run the tests
npm run lint|Check the code
npm outdated|Packages with updates
npx |Run a package once
yarn install|Install packages
yarn dev|Start the dev server
pnpm install|Install packages
pnpm dev|Start the dev server
bun install|Install packages
docker ps|Running containers
docker compose up -d|Start in the background
docker compose down|Stop and remove
docker compose logs -f|Follow the logs
docker images|List images
docker logs -f |Follow a container's logs
docker exec -it |Open a shell in a container
python3 -m venv .venv|Create an environment
source .venv/bin/activate|Use the environment
pip install -r requirements.txt|Install packages
cargo build|Build
cargo run|Build and run
cargo test|Run the tests
cargo clippy|Check the code
go run .|Build and run
go test ./...|Run the tests
go mod tidy|Tidy the modules
make|Build the first target
brew install |Install a program
brew update|Get new formulas
brew upgrade|Update programs
brew services list|Running services
ls -la|Every file, with details
cd ..|One folder up
mkdir -p |Create folders
cat |Show a file
tail -f |Follow a file
grep -rn "|Search in files
find . -name "|Find files by name
chmod +x |Make a file executable
curl -I |Only the headers of a page
lsof -i :3000|What uses port 3000
kill -9 |Stop a process at once
df -h|Free disk space
du -sh *|Size of each item here
open .|Open this folder in the Finder
code .|Open this folder in VS Code
claude|Start Claude Code
clear|Clear the screen
history|Commands used before
exit|Close the shell`
  .split('\n')
  .map((line) => {
    const at = line.lastIndexOf('|');
    return { text: line.slice(0, at), note: line.slice(at + 1) };
  });

const SECRET = /passw(or)?d|secret|token|api[-_]?key|authorization|bearer |sk-|ghp_|github_pat_|akia|:\/\/[^/\s]*:[^/\s]*@/i;

/** Whether a command that was run may be suggested: not when it began with a space, or has a password in it. */
export const mayKeep = (command: string): boolean => command.length > 2 && command.length <= 200 && !command.startsWith(' ') && !SECRET.test(command);

/** What the user ran before (newest first), then the project's own commands, then everyday ones. */
export function suggest(typed: string, used: readonly string[], tasks: readonly string[]): Suggestion[] {
  const text = typed.trimStart();
  const out: Suggestion[] = [];
  if (!text) return out;
  const seen = new Set<string>();
  const add = (list: Iterable<Suggestion>): void => {
    for (const s of list) {
      if (out.length >= MAX_SHOWN) return;
      const key = s.text.trimEnd();
      if (s.text.length <= text.length || !s.text.startsWith(text) || seen.has(key) || key === text.trimEnd()) continue;
      seen.add(key);
      out.push(s);
    }
  };
  // One place at least is for a command of this project.
  const task = tasks.find((t) => t.startsWith(text) && t !== text && !used.includes(t));
  add(used.slice(0, 3_000).map((t) => ({ text: t, note: 'Used before' })));
  if (task && out.length >= MAX_SHOWN) {
    out.pop();
    out.push({ text: task, note: 'This project' });
  }
  add(tasks.map((t) => ({ text: t, note: 'This project' })));
  add(COMMON);
  return out;
}

/** `id;e;git st`: typed so far; `id;d;git status`: run. Null when it is not from DevLite's own shell. */
export function parseSaid(data: string, id: string): { done: boolean; text: string } | null {
  const [from, kind] = data.split(';', 2);
  if (from !== id || (kind !== 'e' && kind !== 'd')) return null;
  return { done: kind === 'd', text: data.slice(id.length + 3) };
}
