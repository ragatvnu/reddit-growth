# reddit-growth

A small CLI to grow **u/CreatorIntelHQ** ([creatorintelhq.com](https://creatorintelhq.com)) by finding relevant Reddit threads to comment on helpfully — without tripping spam filters or getting shadowbanned.

It scans a set of creator/AI/small-business subreddits, scores fresh posts for relevance, and uses Claude (`claude-sonnet-4-6`) to draft genuinely helpful replies. It also tracks the comments you actually make so you can keep your self-promo ratio low and your daily volume sane.

All data lives locally in `~/.reddit-growth/data.json`. Reddit reads use the public JSON API — no Reddit login or OAuth required.

## Requirements

- Node.js 18+ (uses the built-in `fetch`)
- An Anthropic API key

## Setup

```bash
cd ~/reddit-growth
npm install
```

### Set your API key

The tool reads `ANTHROPIC_API_KEY` from the environment.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

To make it stick, add that line to your `~/.bashrc` / `~/.zshrc`, or copy `.env.example` to `.env` and source it:

```bash
cp .env.example .env
# edit .env, then:
set -a; source .env; set +a
```

(There's no dotenv dependency — the tool only reads the environment variable, so you must export it yourself.)

## Commands

### Scan for opportunities

```bash
node index.js scan
```

- Fetches the latest 25 posts from each monitored subreddit.
- Keeps only posts **under 6 hours old** that match at least one keyword and that you haven't seen before.
- Scores each post 0–1:
  - `topic_score`  = keyword matches / 5 (capped at 1.0) × 0.5
  - `velocity_score` = upvotes / 50 (capped at 1.0) × 0.3
  - `comment_score`  = comments / 20 (capped at 1.0) × 0.2
- Keeps posts scoring **≥ 0.15**, takes the **top 5**, and drafts a reply for each with Claude.
- Marks scanned posts as seen and records the scan time, then prints a safety summary.

If Reddit rate-limits or a fetch fails, that subreddit is skipped with a warning and the scan continues.

### Draft a reply for one post

```bash
node index.js reply https://www.reddit.com/r/YoutubeCreators/comments/abc123/some_post/
```

Fetches that single post and prints one drafted reply. Nothing is saved.

### Log a comment you made

```bash
node index.js log https://www.reddit.com/r/YoutubeCreators/comments/abc123/some_post/
# mark it as self-promotional (mentioned the site):
node index.js log https://www.reddit.com/r/.../ --promo
```

Appends an entry to `comments_made[]` and prints:

```
Logged. Comments today: 3. Self-promo ratio: 5.0%
```

Use `--promo` whenever the comment links or mentions creatorintelhq.com, so the self-promo ratio stays honest.

### Account health

```bash
node index.js status
```

Shows comments today, comments this week, top subreddits engaged, self-promo ratio, last scan time, and warnings if you've made **5+ comments today** or your **self-promo ratio is ≥ 8%**.

### Re-surface a post

```bash
node index.js unsee t3_abc123
```

Removes a post ID from `seen_posts[]` so the next `scan` can pick it up again.

## Staying un-shadowbanned

The tool is built around two guardrails, surfaced in `scan` and `status`:

- **Keep daily comments modest** — warnings start at 5/day.
- **Keep self-promo under ~8%** — most comments should be pure value with no link. Only use `--promo` (and only mention the site) when it genuinely answers the question.

The drafts deliberately lead with real help and mention the site only when relevant — but you're the human in the loop. Read every draft before posting.

## Monitored subreddits

r/AIToolsAndTips, r/VideoEditing, r/indieHackers, r/YoutubeCreators, r/NewToReddit, r/LearnToReddit, r/smallbusiness

## Data file

`~/.reddit-growth/data.json`

```json
{
  "seen_posts": ["abc123"],
  "comments_made": [
    {
      "url": "https://reddit.com/...",
      "subreddit": "AIToolsAndTips",
      "timestamp": "2026-06-29T10:00:00Z",
      "is_self_promo": false
    }
  ],
  "last_scan": "2026-06-29T10:00:00Z"
}
```
