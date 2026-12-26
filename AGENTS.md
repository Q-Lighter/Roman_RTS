# Rules for this project

Roman invasion wave survival RTS, played in a web browser on a computer.

## Read first
- `PLAN.md` is the game design. `ROADMAP.md` is the build order.
- Build only the update asked for. Do not start later ones.
- If the plan is unclear or contradicts itself, ask before guessing.

## Git: after every build, fix or change
1. Check the game runs with no console errors.
2. Commit to `main` with a clear message.
3. Push to `origin main`.
4. Report the commit hash.

- Work directly on `main`. Do not create branches (including `freebuff/` ones) or pull requests.
- Never force-push.
- If the push fails or `main` is blocked, say so plainly and give the error. Do not claim it was pushed.

## Code
- Plain HTML, CSS and JavaScript modules with Three.js, with no build step.
- Must run from GitHub Pages, served from the root of `main`. Use relative paths.
- Pin the Three.js version.
- Keep all costs, timers, health, damage and speeds in one settings file.
- Split code into small files by job (map, camera, units, buildings, input, settings).
- Do not break features from earlier updates.

## When you finish
Say what you built, how to test it in simple steps, and anything not done.
