// Operational gift notices belong only in this project's personal update channel.
export const PRIVATE_GIFT_GUILD = '622667034391609384';
export const PRIVATE_GIFT_CHANNEL = '1549361251401072640';

export async function verifiedGiftReviewWebhook(fetchImpl, webhookUrl) {
  try {
    const url = new URL(webhookUrl);
    if (url.protocol !== 'https:' || url.hostname !== 'discord.com' || url.username || url.password || url.port
        || url.search || url.hash || !/^\/api\/webhooks\/\d{15,25}\/[A-Za-z0-9._-]+$/.test(url.pathname)) return null;
    const response = await fetchImpl(webhookUrl, {redirect:'error', signal:AbortSignal.timeout(15000)});
    if (!response.ok) return null;
    const target = await response.json();
    return String(target.guild_id) === PRIVATE_GIFT_GUILD && String(target.channel_id) === PRIVATE_GIFT_CHANNEL
      ? webhookUrl : null;
  } catch { return null; }
}

export async function notifyGiftPollReviews({fetchImpl, webhookUrl, reviews = [], guildId, channelId}) {
  const prefix = 'https://discord.com/channels/' + guildId + '/' + channelId + '/';
  const pending = reviews.filter(item => typeof item?.reason === 'string' && typeof item.sourceUrl === 'string'
    && item.sourceUrl.startsWith(prefix) && /^\d{15,25}$/.test(item.sourceUrl.slice(prefix.length))).slice(0,3);
  if (!pending.length) return {notified:0};
  if (guildId !== PRIVATE_GIFT_GUILD || !await verifiedGiftReviewWebhook(fetchImpl, webhookUrl))
    return {notified:0, warning:'Personal gift review destination could not be verified'};
  const clean = value => String(value).replace(/[<>@`]/g,'').slice(0,240);
  const response = await fetchImpl(webhookUrl, {method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
    headers:{'Content-Type':'application/json'}, body:JSON.stringify({
      content:['🎁 ギフトコード自動取得で確認が必要です。',
        ...pending.map(item=>'理由：'+clean(item.reason)+'\n投稿：<'+item.sourceUrl+'>')].join('\n\n'),
      allowed_mentions:{parse:[]}, flags:4
    })});
  if (!response.ok) throw Error('Personal gift review notification failed (HTTP '+response.status+')');
  return {notified:pending.length,messages:1};
}
