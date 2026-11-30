// ─────────────────────────────────────────────────────────────
// Media the Lion can show inside the chat, instead of sending
// parents away to other pages or social platforms.
//   • DCB photos, matched to the DCB pages an answer links to
//   • DCB's virtual campus tour, for questions about the campus
//   • DCB's short videos, once DCB supplies them (see VIDEOS)
// Every item is DCB's own material; confirm usage with DCB marketing.
// ─────────────────────────────────────────────────────────────
import { EVIDENCE } from "../compass/journeyData";
import { DCB_HOME, SECTIONS } from "../site/siteData";

const DCB = "https://beijing.dulwich.org";
const ASSETS = "https://assets.dulwich.org/dulwich";
const norm = (u) =>
  String(u)
    .replace(/[#?].*$/, "")
    .replace(/\/+$/, "")
    .toLowerCase();

// From DCB's "Take a look at DCB with our new Virtual Tour!" page
export const VIRTUAL_TOUR = {
  kind: "tour",
  title: "DCB virtual campus tour",
  url: "https://virtualtour.dulwich.org/beijing",
  page: `${DCB}/dulwich-life/virtual-tour`,
  thumb: `${ASSETS}/blocks/92224/p/image/virtual-tour1.jpg`,
  images: [
    {
      url: `${ASSETS}/blocks/92224/p/image/virtual-tour1.jpg`,
      alt: "DCB virtual tour",
    },
    {
      url: `${ASSETS}/blocks/92226/p/image/virtual-tour2-20230202-082927-403.jpg`,
      alt: "DCB virtual tour",
    },
    {
      url: `${ASSETS}/blocks/92228/p/image/virtual-tour3.jpg`,
      alt: "DCB virtual tour",
    },
  ],
};

// DCB's short-form videos, tagged by topic. Add them as DCB supplies them:
//   type: "youtube" (an embed URL), "vimeo" (an embed URL) or "mp4" (a file URL)
//   page: the DCB page it belongs to; keywords: words that should bring it up
export const VIDEOS = [
  // {
  //   title: "Swimming at DCB",
  //   type: "mp4",
  //   url: "https://…/swimming.mp4",
  //   poster: "https://assets.dulwich.org/…/poster.jpg",
  //   page: `${DCB}/learning/holistic-education/sports`,
  //   keywords: ["swim"],
  // },
];

// Photos by DCB page, taken from the verified journey cards
const PAGE_IMAGES = new Map();
function addImage(pageUrl, image) {
  const key = norm(pageUrl);
  if (!PAGE_IMAGES.has(key)) PAGE_IMAGES.set(key, []);
  const list = PAGE_IMAGES.get(key);
  if (!list.some((i) => i.url === image.url)) list.push(image);
}
EVIDENCE.forEach((e) => {
  if (e.media?.type === "image") {
    addImage(e.source.url, {
      kind: "image",
      url: e.media.url,
      alt: e.media.alt || e.title,
      title: e.title,
      page: e.source.url,
    });
  }
});
// The tour's photos also illustrate the facilities and visit pages
[
  `${DCB}/why-dulwich/our-college/facilities`,
  `${DCB}/admissions/visit/visit-us`,
  VIRTUAL_TOUR.page,
].forEach((p) =>
  VIRTUAL_TOUR.images.forEach((i) =>
    addImage(p, {
      ...i,
      kind: "image",
      title: "Around the campus",
      page: VIRTUAL_TOUR.page,
    }),
  ),
);

const TOUR_PAGES = new Set(
  [
    `${DCB}/why-dulwich/our-college/facilities`,
    `${DCB}/admissions/visit/visit-us`,
    VIRTUAL_TOUR.page,
  ].map(norm),
);

// The tour appears when someone wants to SEE the campus, not whenever
// "campus" is mentioned ("see you on campus soon" shouldn't bring it up)
const TOUR_WORDS =
  /\b(?:virtual tour|campus tour|tour (?:of|around) (?:the |our )?(?:campus|school|college)|look around|walk around|show me (?:the |your |around )?(?:campus|school|facilities|spaces)|(?:pictures?|photos?|images?|videos?) of (?:the |your |our )?(?:campus|school|college|facilities|spaces)|show me (?:some )?(?:pictures|photos|images)|what (?:does|do) (?:the )?(?:campus|school|facilities) look like|facilities|outdoor (?:spaces|areas|play)|playgrounds?|swimming pool|sports (?:hall|dome|fields?)|library|libraries|theatres?|classrooms)\b/i;

// Goodbyes never get media underneath
const GOODBYE =
  /\b(?:good ?bye|bye for now|see you (?:soon|on campus|then)|take care)\b/i;

// The media to show under one answer
export function mediaFor({ question = "", answer = "" }) {
  const links = [
    ...String(answer).matchAll(/https?:\/\/beijing\.dulwich\.org[^\s)\]>]*/gi),
  ].map((m) => m[0]);
  const linked = new Set(links.map(norm));

  const images = [];
  linked.forEach((l) =>
    (PAGE_IMAGES.get(l) || []).forEach((i) => {
      if (!images.some((x) => x.url === i.url)) images.push(i);
    }),
  );

  const text = `${question} ${answer}`.toLowerCase();
  const videos = VIDEOS.filter(
    (v) =>
      (v.page && linked.has(norm(v.page))) ||
      (v.keywords || []).some((k) => text.includes(k.toLowerCase())),
  ).map((v) => ({ kind: "video", ...v }));

  const tour =
    !GOODBYE.test(answer) &&
    // what the parent asked decides, not words in the Lion's answer
    // ("Playground Pals" is a leadership scheme, not a request for the tour)
    (TOUR_WORDS.test(question) || [...linked].some((l) => TOUR_PAGES.has(l)))
      ? VIRTUAL_TOUR
      : null;

  // A Google Meet link in the answer: show it as a meeting card
  const meetMatch = String(answer).match(
    /https:\/\/meet\.google\.com\/[a-z0-9-]+/i,
  );
  const meeting = meetMatch
    ? {
        url: meetMatch[0],
        when:
          (String(answer).match(
            /\b(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\s+\d{1,2}\s+[A-Z][a-z]+,?\s+\d{1,2}:\d{2}\s*(?:AM|PM|am|pm)(?:\s+Beijing time)?/,
          ) || [])[0] || null,
      }
    : null;

  return {
    images: images.slice(0, 4),
    videos: videos.slice(0, 2),
    tour,
    meeting,
  };
}

// When Compass is showing media under an answer, drop the agent's
// "I can't show images" remarks (it doesn't know Compass can). For
// "I can't send images, but you can explore X", keep "You can explore X".
const CANT_SHOW =
  /\b(?:can(?:no|['’])?t|cannot|am not able to|unable to|don['’]t have the ability to)\b[^.!?\n]*\b(?:images?|pictures?|photos?|photographs?|videos?|visuals?)\b/i;

export function cleanAnswer({ question = "", answer = "" }) {
  const { images, videos, tour } = mediaFor({ question, answer });
  if (!images.length && !videos.length && !tour) return answer;

  // Protect links and web addresses (their dots aren't sentence ends)
  const saved = [];
  const protectedText = String(answer).replace(
    /\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g,
    (m) => `\u0000${saved.push(m) - 1}\u0000`,
  );

  const fixSentence = (sentence) => {
    if (!CANT_SHOW.test(sentence)) return sentence;
    const but = sentence.match(/,\s*but\s+(.*)$/i);
    if (!but) return ""; // drop the whole remark
    return but[1].charAt(0).toUpperCase() + but[1].slice(1);
  };

  // Paragraph by paragraph, so the agent's paragraph breaks are kept
  const cleaned = protectedText
    .split(/\n{2,}/)
    .map((para) =>
      para
        .split(/(?<=[.!?])[ \t]+/)
        .map(fixSentence)
        .filter(Boolean)
        .join(" ")
        .trim(),
    )
    .filter(Boolean)
    .join("\n\n")
    .replace(/\u0000(\d+)\u0000/g, (_, i) => saved[Number(i)]);

  return cleaned.length > 20 ? cleaned : answer;
}

// ── Pages the Lion mentions out loud ────────────────────────
// In voice calls the Lion says "the student leadership page of our website"
// instead of reading a link. Compass recognises the page and shows the link
// (and its photos) under the caption.

// Extra words people (and the Lion) use for each page, by section id
const ALIASES = {
  sports: ["sport", "sports", "pe", "physical education"],
  arts: ["arts", "art", "music", "drama", "performing arts", "visual arts"],
  mandarin: ["mandarin", "chinese", "languages"],
  stem: ["stem", "se21", "science", "technology"],
  leadership: ["leadership", "student leadership"],
  cca: ["co-curricular", "cocurricular", "activities", "cca", "ccas"],
  beyond: ["beyond the classroom", "trips", "residentials"],
  junior: ["junior school", "junior"],
  senior: ["senior school", "senior"],
  ducks: ["ducks", "early years"],
  ibdp: ["ib", "ib diploma", "ibdp", "diploma"],
  careers: ["university", "careers", "counselling", "counseling"],
  overview: ["admissions"],
  "how-to-apply": ["apply", "application", "how to apply"],
  fees: ["fees"],
  visit: ["visit", "visit us", "tours", "campus visit"],
  enquire: ["enquire", "enquiry", "contact"],
  wellbeing: ["wellbeing", "well-being", "pastoral"],
  facilities: ["facilities", "campus", "environment"],
  "air-quality": ["air quality"],
  safeguarding: ["safeguarding"],
  "dulwich-difference": ["dulwich difference"],
  "vision-values": ["vision", "values"],
  "academic-results": ["results", "academic results", "igcse"],
  university: ["matriculation", "university destinations"],
  "student-stories": ["student stories"],
  parents: ["parents", "meet our parents"],
  calendar: ["calendar", "school calendar"],
  alumni: ["alumni"],
};

const PAGE_INDEX = SECTIONS.map((s) => ({
  url: DCB_HOME + s.path,
  label: s.title,
  words: [s.title.toLowerCase(), ...(ALIASES[s.id] || [])],
}));

// "the student leadership page", "our sports section", "the IB Diploma page"
const PAGE_MENTION =
  /\b(?:the|our|its)\s+([a-z0-9 &/'’-]{2,50}?)\s+(?:page|section)s?\b/gi;

export function spokenLinks(text = "") {
  const found = [];
  for (const m of String(text).matchAll(PAGE_MENTION)) {
    const phrase = ` ${m[1].toLowerCase()} `;
    let best = null;
    PAGE_INDEX.forEach((p) =>
      p.words.forEach((w) => {
        if (phrase.includes(` ${w} `) && (!best || w.length > best.len)) {
          best = { page: p, len: w.length };
        }
      }),
    );
    if (best && !found.some((f) => f.url === best.page.url))
      found.push(best.page);
  }
  return found.slice(0, 3).map(({ url, label }) => ({ url, label }));
}
