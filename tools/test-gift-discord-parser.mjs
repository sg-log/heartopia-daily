import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = [
  "../apps-script/gift-code-config.gs",
  "../apps-script/gift-code-parser.gs",
  "../apps-script/gift-code-storage.gs"
].map(path => fs.readFileSync(new URL(path, import.meta.url), "utf8")).join("\n\n");

const context = {
  console,
  pad2_: value => String(value).padStart(2, "0"),
  Utilities: {
    formatDate(date, _tz, _pattern) {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Tokyo",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      }).formatToParts(date).reduce((acc, part) => {
        acc[part.type] = part.value;
        return acc;
      }, {});
      return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute;
    }
  }
};
vm.createContext(context);
vm.runInContext(source, context);

const newyear = JSON.parse(fs.readFileSync(new URL('./gift-newyear-fixture.json', import.meta.url), 'utf8'));
test('official New Year Redeem by deadline accepts at and Unicode minus with explicit UTC offset',()=>{
  const parsed=context.parseDiscordGiftAnnouncement_(newyear.english.text,{rewardNameMap:{}});
  assert.equal(parsed.ok,true);assert.equal(parsed.code,newyear.code);
  assert.equal(parsed.expiresAt,newyear.expiresAt);
  assert.equal(parsed.rawReward.split('\n').length,5);
  assert.equal(parsed.rawReward,'Wishing Star×50\nMermaid Fish Attractor×3\nFertilizer×3\nBird Feed×3\nRepair Kit×3');
  assert.equal(context.parseDiscordGiftAnnouncement_(newyear.english.text.replace('UTC−5','UTC-5')).expiresAt,newyear.expiresAt);
  for(const invalid of ['January 30, 2027 at 9:00 PM','February 30, 2027 at 9:00 PM (UTC−5)',
    'January 30, 2027 at 0:00 PM (UTC−5)','January 30, 2027 at 9:60 PM (UTC−5)',
    'January 30, 2027 at 9:00 PM (UTC−15)','tomorrow']){
    const body=newyear.english.text.replace('January 30, 2027 at 9:00 PM (UTC−5)',invalid);
    assert.equal(context.parseDiscordGiftAnnouncement_(body).ok,false,invalid);
  }
  assert.equal(context.parseDiscordGiftAnnouncement_(newyear.english.text.replace('Bird Feed ×3','Bird Feed ×?')).ok,false);
  assert.equal(context.parseDiscordGiftAnnouncement_(newyear.english.text+'\nGift Code: another27').ok,false);
});

test('official weekly gifts with double code fences and the :s epoch label parse without guessing',()=>{
  const text='Freebies are ready:\n💫 Wishing star ×3\n🧰 Repair Kit ×3\n🌱 Growth Booster ×10\n🎁 Gift Code: ``q2r6k9n4a8m5``\nRedemption Deadline: <t:1801843140:s>';
  const parsed=context.parseDiscordGiftAnnouncement_(text);
  assert.equal(parsed.ok,true);assert.equal(parsed.code,'q2r6k9n4a8m5');
  assert.equal(parsed.reward,'願い星×3\nRepair Kit×3\nGrowth Booster×10');
  assert.equal(parsed.expiresAt,'2027-02-06T00:59');
  assert.equal(context.parseDiscordGiftAnnouncement_(text.replace('``q2r6k9n4a8m5``','```q2r6k9n4a8m5```')).code,parsed.code);
  assert.equal(context.parseDiscordGiftAnnouncement_(text+'\nGift Code: other123').ok,false);
  assert.equal(context.parseDiscordGiftAnnouncement_(text.replace('``q2r6k9n4a8m5``','``q2r6k9n4a8m5 ``')).ok,false);
});

test('parses an explicit Japanese gift-content heading and multiline rewards', () => {
  const result=context.parseDiscordGiftAnnouncement_('🎁 ギフトコード：season2026\n🎃ギフトコード内容：\nかぼちゃの種×10\nツルツルオーク ×2\n良質木材 ×5\n良質肥料 ×10\n⏰ 有効期限：2026年12月01日 00:59（UTC+9）まで',{rewardNameMap:{}});
  assert.equal(result.ok,true);assert.equal(result.code,'season2026');
  assert.equal(result.reward,'かぼちゃの種×10\nツルツルオーク×2\n良質木材×5\n良質肥料×10');
  assert.equal(result.expiresAt,'2026-12-01T00:59');
});

test('recognises the explicit English Rewards heading without a colon', () => {
  const text='Gift Code: season2027\n✨ Rewards\nSeed ×10\nTimber ×2\nRedemption Deadline: 2026/12/01 00:59 UTC+9';
  assert.equal(context.looksLikeDiscordGiftAnnouncement_(text),true);
  const result=context.parseDiscordGiftAnnouncement_(text,{rewardNameMap:{}});
  assert.equal(result.ok,true);assert.equal(result.expiresAt,'2026-12-01T00:59');
});

test('does not publish the valid prefix of an incomplete multiline reward list', () => {
  for(const invalid of ['Dye ×?','more rewards…','something else']){
    const result=context.parseDiscordGiftAnnouncement_('Gift Code: failclosed2026\nRewards:\nSeed ×10\n'+invalid+'\nRedemption Deadline: 2026/12/01 00:59',{rewardNameMap:{}});
    assert.equal(result.ok,false);
  }
});

test('an explicit reward heading is required after a code', () => {
  const result=context.parseDiscordGiftAnnouncement_('Gift Code: failclosed2027\nSeed ×10\nTimber ×2\nRedemption Deadline: 2026/12/01 00:59',{rewardNameMap:{}});
  assert.equal(result.ok,false);
});

test("parses current Heartopia Discord announcement and localizes verified reward names", () => {
  const text = [
    "🎁Rewards: Wishing star ×3, Dye ×2, Flawless Fluorite ×1",
    "🔑Gift Code: r8a4k6p5q3m1",
    "⏰Redemption Deadline: 2026年10月1日 0:59"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: {
      "Wishing star": "願い星",
      "Dye": "染色剤",
      "Flawless Fluorite": "無垢な蛍石"
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, "r8a4k6p5q3m1");
  assert.equal(result.reward, "願い星×3\n染色剤×2\n無垢な蛍石×1");
  assert.equal(result.rawReward, "Wishing star×3\nDye×2\nFlawless Fluorite×1");
  assert.equal(result.expiresAt, "2026-10-01T00:59");
  assert.deepEqual(Array.from(result.unresolvedRewardNames), []);
});

test("parses Discord timestamp token into JST", () => {
  const unixSeconds = Math.floor(Date.UTC(2026, 8, 30, 15, 59, 0) / 1000);
  const text = [
    "🎁 Rewards: Wishing star x3",
    "🔑 Gift Code: abcdef123456",
    "⏰ Redemption Deadline: <t:" + unixSeconds + ":F>"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: { "Wishing star": "願い星" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.expiresAt, "2026-10-01T00:59");
});

test("keeps unknown reward in English instead of guessing Japanese", () => {
  const text = [
    "Rewards: Mystery Token ×5, Dye ×2",
    "Gift Code: z9y8x7w6",
    "Redemption Deadline: 2026/10/02 12:30"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: { "Dye": "染色剤" }
  });

  assert.equal(result.ok, true);
  assert.equal(result.reward, "Mystery Token×5\n染色剤×2");
  assert.deepEqual(Array.from(result.unresolvedRewardNames), ["Mystery Token"]);
});

test("fails closed on multiple gift codes", () => {
  const text = [
    "Rewards: Dye ×2",
    "Gift Code: abcdef123",
    "Gift Code: ghijkl456"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: { "Dye": "染色剤" }
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /複数/);
});

test("fails closed when reward format is ambiguous", () => {
  const text = [
    "Rewards: Dye, Flawless Fluorite ×1",
    "Gift Code: abcdef123"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: {}
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /Rewards/);
});

test("detects announcement markers without matching the site's Japanese Discord notification", () => {
  assert.equal(context.looksLikeDiscordGiftAnnouncement_(
    "🎁Rewards: Dye ×2\n🔑Gift Code: abcdef123"
  ), true);

  assert.equal(context.looksLikeDiscordGiftAnnouncement_(
    "🎁 新しいギフトコードを追加しました！\nコード：abcdef123\n報酬：染色剤×2"
  ), false);
});

test("accepts Discord markdown around labels and inline-code gift code", () => {
  const text = [
    "🎁**Rewards:** Wishing star ×3, Dye ×2",
    "🔑**Gift Code:** r8a4k6p5q3m1",
    "⏰**Redemption Deadline:** <t:1790809140:F>"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: {
      "Wishing star": "願い星",
      "Dye": "染色剤"
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, "r8a4k6p5q3m1");
  assert.equal(result.reward, "願い星×3\n染色剤×2");
});


test("parses announcement-channel freebies list without a Rewards label", () => {
  const text = [
    "Freebies are ready, don't forget to claim them:",
    "🌟 Wishing star ×3",
    "🎨 Dye ×2",
    "💎 Flawless Fluorite ×1",
    "",
    "🎁 Gift Code: p5m1k9q6a2r7",
    "Redemption Deadline: 2026年10月1日 0:59"
  ].join("\n");

  assert.equal(context.looksLikeDiscordGiftAnnouncement_(text), true);
  const result = context.parseDiscordGiftAnnouncement_(text, {
    rewardNameMap: {
      "Wishing star": "願い星",
      "Dye": "染色剤",
      "Flawless Fluorite": "無垢な蛍石"
    }
  });

  assert.equal(result.ok, true);
  assert.equal(result.code, "p5m1k9q6a2r7");
  assert.equal(result.reward, "願い星×3\n染色剤×2\n無垢な蛍石×1");
  assert.equal(result.expiresAt, "2026-10-01T00:59");
});

test("accepts Japanese official reward labels without marking Japanese names unresolved", () => {
  const text = [
    "報酬：願い星 ×3、染色剤 ×2、無垢な蛍石 ×1",
    "ギフトコード：jpcode123",
    "交換期限：2026年10月1日 0:59"
  ].join("\n");

  const result = context.parseDiscordGiftAnnouncement_(text, { rewardNameMap: {} });
  assert.equal(result.ok, true);
  assert.equal(result.reward, "願い星×3\n染色剤×2\n無垢な蛍石×1");
  assert.deepEqual(Array.from(result.unresolvedRewardNames), []);
});

test("sorts Discord snowflakes without bigint", () => {
  const ids = ["210", "9", "1000", "99", "010"].sort(context.compareDiscordSnowflakes_);
  assert.deepEqual(Array.from(ids), ["9", "010", "99", "210", "1000"]);
});

test('invalid labeled rewards never fall back to an unrelated valid pre-code item', () => {
  const parsed=context.parseDiscordGiftAnnouncement_('願い星 ×3\nGift Code: season123\nRewards:\n染色剤 ×2\n良質木材 unknown\nRedemption Deadline: 2099/12/01 00:59',{rewardNameMap:{}});
  assert.equal(parsed.ok,false);
});

test('English month and explicit UTC offset convert 12-hour time across the JST date boundary', () => {
  for (const [input, expected] of [
    ['November 30, 2026, 10:59 AM (UTC-5)', '2026-12-01T00:59'],
    ['December 31, 2026, 12:00 PM (UTC-5)', '2027-01-01T02:00'],
    ['November 30, 2026, 12:00 AM (UTC+9)', '2026-11-30T00:00'],
    ['November 30, 2026, 10:59 AM (UTC+05:30)', '2026-11-30T14:29']
  ]) assert.equal(context.parseDiscordGiftDeadline_(input), expected);
});

test('impossible or ambiguous English deadlines remain unresolved', () => {
  for (const input of [
    'November 30, 2026, 10:59 AM', 'November 30, 2026, 10:59 AM (EST)',
    'February 30, 2026, 10:59 AM (UTC-5)', 'November 30, 2026, 13:59 AM (UTC-5)',
    'November 30, 2026, 00:59 AM (UTC-5)', 'November 30, 2026, 10:99 AM (UTC-5)',
    'November 30, 2026, 10:59 AM (UTC-14:30)', 'Nov 30, 2026, 10:59 AM (UTC-5)'
  ]) assert.equal(context.parseDiscordGiftDeadline_(input), '', input);
});

test('Valid Until binds the explicit deadline and retains unknown English reward names', () => {
  const parsed = context.parseDiscordGiftAnnouncement_('Gift Code: season123\nRewards\nPumpkin Seeds ×10\nQuality Timber ×5\nValid Until: November 30, 2026, 10:59 AM (UTC-5)', {rewardNameMap:{}});
  assert.equal(parsed.ok, true);
  assert.equal(parsed.expiresAt, '2026-12-01T00:59');
  assert.equal(parsed.reward, 'Pumpkin Seeds×10\nQuality Timber×5');
  assert.deepEqual(Array.from(parsed.unresolvedRewardNames), ['Pumpkin Seeds','Quality Timber']);
});

test('an unparsed explicit Valid Until cannot become an active code with no deadline', () => {
  for (const deadline of ['tomorrow','November 30, 2026, 10:59 AM (EST)','']) {
    const parsed = context.parseDiscordGiftAnnouncement_('Gift Code: season123\nRewards: Seed ×10\nValid Until: '+deadline, {rewardNameMap:{}});
    assert.equal(parsed.ok, false);
  }
});
