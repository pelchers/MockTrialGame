# How recordings reach cards

The publisher verifies media, measures its length, calculates its SHA-256 digest and writes a JSON record beside the role's video. It refuses a recording under 4 seconds a step and converts titles and steps to plain text. The checkout-local catalog reads those records. A Workboard installation with video support joins the exact card IDs to each recording. The closeout hook compares local ADR completion markers across events and sends the recording skill's instructions to the active author.

`scripts/feature-demos/install.py TARGET` copies the component into another checkout and registers the closeout hook in `.claude/settings.json` and `.codex/hooks.json`. A rerun replaces an older hook command in place rather than adding a second one.
