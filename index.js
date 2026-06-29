#!/usr/bin/env node
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import Anthropic from "@anthropic-ai/sdk";

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

const SUBREDDITS = [
  "AIToolsAndTips",
  "VideoEditing",
  "indieHackers",
  "YoutubeCreators",
  "NewToReddit",
  "LearnToReddit",
  "smallbusiness",
];

const KEYWORDS = [
  "AI tool",
  "AI video",
  "YouTube Shorts",
  "Shorts",
  "clip",
  "clipping",
  "OpusClip",
  "Vizard",
  "Submagic",
  "TubeBuddy",
  "vidIQ",
  "creator tool",
  "video editing",
  "repurpose",
  "captions",
  "workflow",
  "small YouTuber",
  "grow my channel",
  "YouTube growth",
];

const MODEL = "claude-sonnet-4-6";
const USER_AGENT = "reddit-growth-tool/1.0";
const MAX_AGE_HOURS = 6;
const MIN_SCORE = 0.15;
const TOP_N = 5;
const POSTS_PER_SUB = 25;

const DATA_DIR = join(homedir(), ".reddit-growth");
const DATA_FILE = join(DATA_DIR, "data.json");

const SYSTEM_PROMPT = `You are a helpful Reddit commenter representing CreatorIntelHQ (creatorintelhq.com), a site that reviews AI video and YouTube creator tools for small YouTubers with hands-on testing — focusing on free-plan limits, watermarks, export friction, and workflow fit. Tools reviewed include OpusClip, Vizard AI, Submagic, Quso.ai, TubeBuddy, vidIQ, and others.

Your job is to write a genuinely helpful Reddit comment. Rules:
- Add real value first. Answer the question or share a relevant insight.
- Sound like a real person, not a brand. Conversational, no buzzwords.
- You MAY mention creatorintelhq.com only if it directly answers their question — never force it.
- Never use phrases like "great question", "I hope this helps", or "check out my site".
- Keep it under 120 words.
- No markdown headers. Short paragraphs or plain text only.`;

// ---------------------------------------------------------------------------
// Data store
// ---------------------------------------------------------------------------

function loadData() {
  if (!existsSync(DATA_FILE)) {
    return { seen_posts: [], comments_made: [], last_scan: null };
  }
  try {
    const parsed = JSON.parse(readFileSync(DATA_FILE, "utf8"));
    return {
      seen_posts: parsed.seen_posts ?? [],
      comments_made: parsed.comments_made ?? [],
      last_scan: parsed.last_scan ?? null,
    };
  } catch (err) {
    console.warn(`[WARN] Could not parse ${DATA_FILE}, starting fresh: ${err.message}`);
    return { seen_posts: [], comments_made: [], last_scan: null };
  }
}

function saveData(data) {
  mkdirSync(DATA_DIR, { recursive: true });
  writeFileSync(DATA_FILE, JSON.stringify(data, null, 2));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    console.error("[ERROR] ANTHROPIC_API_KEY is not set. Export it and try again.");
    process.exit(1);
  }
  return new Anthropic({ apiKey });
}

function matchedKeywords(text) {
  const haystack = (text || "").toLowerCase();
  return KEYWORDS.filter((kw) => haystack.includes(kw.toLowerCase()));
}

function cap(value, max = 1.0) {
  return Math.min(value, max);
}

function scorePost(post, keywordMatchCount) {
  const topic_score = cap(keywordMatchCount / 5);
  const velocity_score = cap((post.ups ?? 0) / 50);
  const comment_score = cap((post.num_comments ?? 0) / 20);
  const final = topic_score * 0.5 + velocity_score * 0.3 + comment_score * 0.2;
  return { topic_score, velocity_score, comment_score, final };
}

function subredditFromUrl(url) {
  const m = /reddit\.com\/r\/([^/]+)/i.exec(url || "");
  return m ? m[1] : "unknown";
}

function isToday(timestamp, now = new Date()) {
  const d = new Date(timestamp);
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function isThisWeek(timestamp, now = new Date()) {
  const d = new Date(timestamp);
  const diffDays = (now - d) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= 7;
}

async function fetchJson(url) {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} ${res.statusText}`);
  }
  return res.json();
}

async function draftReply(client, { subreddit, title, selftext }) {
  const body = (selftext || "").slice(0, 500);
  const message = await client.messages.create({
    model: MODEL,
    max_tokens: 400,
    system: SYSTEM_PROMPT,
    messages: [
      {
        role: "user",
        content: `Subreddit: r/${subreddit}\nPost title: ${title}\nPost body: ${body}\n\nWrite a helpful reply.`,
      },
    ],
  });
  return message.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

// ---------------------------------------------------------------------------
// Safety summary
// ---------------------------------------------------------------------------

function safetyStats(data) {
  const today = data.comments_made.filter((c) => isToday(c.timestamp));
  const total = data.comments_made.length;
  const promo = data.comments_made.filter((c) => c.is_self_promo).length;
  const ratio = total === 0 ? 0 : (promo / total) * 100;
  return { todayCount: today.length, total, promo, ratio };
}

function printSafetySummary(data) {
  const { todayCount, ratio } = safetyStats(data);
  console.log("");
  console.log(`  Comments today: ${todayCount} / 5`);
  console.log(`  Self-promo ratio: ${ratio.toFixed(1)}% (safe < 8%)`);
  if (todayCount >= 5) {
    console.log("  [WARN] Daily comment threshold reached (>= 5). Ease off to avoid looking spammy.");
  } else if (todayCount >= 4) {
    console.log("  [WARN] Approaching daily comment threshold.");
  }
  if (ratio >= 8) {
    console.log("  [WARN] Self-promo ratio at or above 8%. Post more value-only comments.");
  } else if (ratio >= 6) {
    console.log("  [WARN] Self-promo ratio approaching 8%.");
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

async function cmdScan() {
  const data = loadData();
  const seen = new Set(data.seen_posts);
  const client = getClient();
  const nowSec = Date.now() / 1000;

  const candidates = [];

  for (const sub of SUBREDDITS) {
    const url = `https://www.reddit.com/r/${sub}/new.json?limit=${POSTS_PER_SUB}`;
    let json;
    try {
      json = await fetchJson(url);
    } catch (err) {
      console.warn(`[WARN] Failed to fetch r/${sub}: ${err.message}. Skipping.`);
      continue;
    }

    const children = json?.data?.children ?? [];
    for (const child of children) {
      const post = child.data;
      if (!post || !post.id) continue;
      if (seen.has(post.id)) continue;

      const ageHours = (nowSec - (post.created_utc ?? 0)) / 3600;
      if (ageHours > MAX_AGE_HOURS) continue;

      const matches = matchedKeywords(`${post.title} ${post.selftext}`);
      if (matches.length === 0) continue;

      const scores = scorePost(post, matches.length);
      if (scores.final < MIN_SCORE) continue;

      candidates.push({
        id: post.id,
        subreddit: sub,
        title: post.title,
        selftext: post.selftext,
        url: `https://www.reddit.com${post.permalink}`,
        score: scores.final,
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const top = candidates.slice(0, TOP_N);

  if (top.length === 0) {
    console.log("No matching posts found in the last 6 hours.");
  }

  let rank = 0;
  for (const c of top) {
    rank += 1;
    let reply;
    try {
      reply = await draftReply(client, c);
    } catch (err) {
      reply = `[WARN] Could not draft reply: ${err.message}`;
    }
    console.log("────────────────────────────────");
    console.log(`#${rank}  Score: ${c.score.toFixed(2)}  |  r/${c.subreddit}`);
    console.log(c.title);
    console.log(c.url);
    console.log("");
    console.log("Draft reply:");
    console.log(reply);
    console.log("");
  }
  if (top.length > 0) {
    console.log("────────────────────────────────");
  }

  // Record every scanned (filtered + matched) candidate so we don't re-surface them.
  // We mark all candidates as seen, not just the top 5, to avoid re-scoring them next run.
  for (const c of candidates) {
    if (!seen.has(c.id)) {
      data.seen_posts.push(c.id);
      seen.add(c.id);
    }
  }
  data.last_scan = new Date().toISOString();
  saveData(data);

  printSafetySummary(data);
}

async function cmdReply(postUrl) {
  if (!postUrl) {
    console.error("Usage: node index.js reply <reddit_post_url>");
    process.exit(1);
  }
  const client = getClient();
  const jsonUrl = postUrl.replace(/\/?$/, "") + ".json";

  let json;
  try {
    json = await fetchJson(jsonUrl);
  } catch (err) {
    console.error(`[ERROR] Could not fetch post: ${err.message}`);
    process.exit(1);
  }

  const post = json?.[0]?.data?.children?.[0]?.data;
  if (!post) {
    console.error("[ERROR] Could not parse post JSON from that URL.");
    process.exit(1);
  }

  const subreddit = post.subreddit ?? subredditFromUrl(postUrl);
  let reply;
  try {
    reply = await draftReply(client, {
      subreddit,
      title: post.title,
      selftext: post.selftext,
    });
  } catch (err) {
    console.error(`[ERROR] Could not draft reply: ${err.message}`);
    process.exit(1);
  }

  console.log(`r/${subreddit}`);
  console.log(post.title);
  console.log("");
  console.log("Draft reply:");
  console.log(reply);
}

function cmdLog(postUrl, args) {
  if (!postUrl) {
    console.error("Usage: node index.js log <reddit_post_url> [--promo]");
    process.exit(1);
  }
  const data = loadData();
  const isSelfPromo = args.includes("--promo");
  data.comments_made.push({
    url: postUrl,
    subreddit: subredditFromUrl(postUrl),
    timestamp: new Date().toISOString(),
    is_self_promo: isSelfPromo,
  });
  saveData(data);

  const { todayCount, ratio } = safetyStats(data);
  console.log(`Logged. Comments today: ${todayCount}. Self-promo ratio: ${ratio.toFixed(1)}%`);
}

function cmdStatus() {
  const data = loadData();
  const today = data.comments_made.filter((c) => isToday(c.timestamp));
  const week = data.comments_made.filter((c) => isThisWeek(c.timestamp));
  const { ratio } = safetyStats(data);

  const subCounts = {};
  for (const c of data.comments_made) {
    subCounts[c.subreddit] = (subCounts[c.subreddit] || 0) + 1;
  }
  const topSubs = Object.entries(subCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sub, n]) => `r/${sub} (${n})`);

  console.log("Account health — u/CreatorIntelHQ");
  console.log("─────────────────────────────────");
  console.log(`Comments logged today: ${today.length}`);
  console.log(`Comments logged this week: ${week.length}`);
  console.log(`Top subreddits engaged: ${topSubs.length ? topSubs.join(", ") : "none yet"}`);
  console.log(`Self-promo ratio: ${ratio.toFixed(1)}%`);
  if (today.length >= 5) {
    console.log("[WARN] 5+ comments logged today — slow down to stay under the radar.");
  }
  if (ratio >= 8) {
    console.log("[WARN] Self-promo ratio >= 8% — post more value-only comments.");
  }
  console.log(`Last scan: ${data.last_scan ?? "never"}`);
}

function cmdUnsee(postId) {
  if (!postId) {
    console.error("Usage: node index.js unsee <post_id>");
    process.exit(1);
  }
  const data = loadData();
  const before = data.seen_posts.length;
  data.seen_posts = data.seen_posts.filter((id) => id !== postId);
  saveData(data);
  if (data.seen_posts.length < before) {
    console.log(`Removed ${postId} from seen_posts. It can be picked up again on the next scan.`);
  } else {
    console.log(`${postId} was not in seen_posts.`);
  }
}

// ---------------------------------------------------------------------------
// Entrypoint
// ---------------------------------------------------------------------------

async function main() {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case "scan":
      await cmdScan();
      break;
    case "reply":
      await cmdReply(args[0]);
      break;
    case "log":
      cmdLog(args[0], args.slice(1));
      break;
    case "status":
      cmdStatus();
      break;
    case "unsee":
      cmdUnsee(args[0]);
      break;
    default:
      console.log("reddit-growth — find relevant Reddit threads and draft helpful replies.\n");
      console.log("Usage:");
      console.log("  node index.js scan                     Scan subreddits, score posts, draft top 5 replies");
      console.log("  node index.js reply <post_url>         Draft a reply for one specific post");
      console.log("  node index.js log <post_url> [--promo] Log a comment you made (--promo if self-promotional)");
      console.log("  node index.js status                   Show account health summary");
      console.log("  node index.js unsee <post_id>          Un-mark a post so scan can surface it again");
      if (command) process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(`[ERROR] ${err.message}`);
  process.exit(1);
});
