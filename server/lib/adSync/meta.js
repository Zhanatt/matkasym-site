/**
 * «Реклама»: расход и показатели объявлений по дням из Meta Marketing API. Ключ META_ADS_TOKEN, право ads_read.
 * Ключ идёт заголовком, а не в адресе: адреса попадают в журналы.
 */
const axios = require('axios');
const { keyOf } = require('./attribute');

const API = () => `https://graph.facebook.com/${process.env.META_API_VERSION || 'v27.0'}`;
const DAY = ['ad_id', 'ad_name', 'campaign_id', 'spend', 'reach', 'actions', 'video_thruplay_watched_actions'].join(',');
const AD = 'id,name,effective_status,campaign_id,creative.thumbnail_width(240).thumbnail_height(426){instagram_permalink_url,thumbnail_url}';
const MAX_COVER = 60_000;

function connect({ token = String(process.env.META_ADS_TOKEN || '').trim(), get = (url, o) => axios.get(url, { timeout: 60000, ...o }) } = {}) {
  if (!token) return null;
  async function ask(path, params) {
    try { return (await get(`${API()}/${path}`, { params, headers: { Authorization: `Bearer ${token}` } })).data; }
    catch (e) {
      const x = e.response?.data?.error;
      throw new Error(x ? `Meta: ${String(x.message || '').split(token).join('***').slice(0, 200)} (код ${x.code})` : 'Meta не ответила');
    }
  }
  async function pages(path, params) {
    const out = [];
    for (let after; ;) {
      const data = await ask(path, { ...params, limit: 200, after });
      out.push(...(data.data || []));
      after = data.paging?.next && data.paging.cursors?.after;
      if (!after) return out;
    }
  }
  return {
    /** Что разрешено ключу и какие рекламные аккаунты он видит. */
    async access() {
      const [rights, accounts] = [await ask('me/permissions', {}), await pages('me/adaccounts', { fields: 'account_id' })];
      return { rights: (rights.data || []).filter(p => p.status === 'granted').map(p => p.permission), accounts: accounts.map(a => String(a.account_id)) };
    },
    /** Строки «объявление и день» за отрезок. */
    days: async (account, since, until) => (await pages(`act_${account}/insights`, { level: 'ad', time_increment: 1, time_range: JSON.stringify({ since, until }), fields: DAY })).map(r => rowOf(r, account)),
    /** Сами объявления по номерам: включено ли, какой пост показывает. */
    async ads(ids) {
      const out = [];
      for (let i = 0; i < ids.length; i += 50) {
        const part = ids.slice(i, i + 50).join(',');
        const data = await ask('', { ids: part, fields: AD }).catch(() => ask('', { ids: part, fields: 'id,name,effective_status,campaign_id' }));   // пост не отдали — хватит названия и статуса
        for (const a of Object.values(data)) if (a?.id) {
          const url = a.creative?.instagram_permalink_url || '';
          out.push({ _id: a.id, name: a.name || '', campaign: a.campaign_id || '', status: a.effective_status || '', url, post: keyOf(url) || '', thumb: a.creative?.thumbnail_url || '' });
        }
      }
      return out;
    },
    /** Обложка картинкой: ссылки Meta живут недолго, поэтому храним саму картинку. */
    async cover(url) {
      if (!/^https:\/\/[\w.-]+\.(fbcdn\.net|cdninstagram\.com|facebook\.com)\//.test(url)) return '';
      try {
        const r = await get(url, { responseType: 'arraybuffer', maxContentLength: 2e6 }), type = String(r.headers?.['content-type'] || '').split(';')[0], b = Buffer.from(r.data);
        return /^image\/(jpeg|png|webp)$/.test(type) && b.length <= MAX_COVER ? `data:${type};base64,${b.toString('base64')}` : '';
      } catch { return ''; }
    },
  };
}

const act = (list, type) => Number((list || []).find(a => a.action_type === type)?.value || 0);
/** «Написали» — начатая переписка, как в столбце «Результаты» Ads Manager. */
const rowOf = (r, account) => ({
  _id: `${r.ad_id}:${r.date_start}`, adId: r.ad_id, account, date: r.date_start, name: r.ad_name || '', campaign: r.campaign_id || '',
  spent: Number(r.spend) || 0, reach: Number(r.reach) || 0,
  people: act(r.actions, 'onsite_conversion.messaging_conversation_started_7d'), clicks: act(r.actions, 'link_click'), views: act(r.actions, 'video_view'), thru: act(r.video_thruplay_watched_actions, 'video_view'),
});

/** Курс доллара Нацбанка. */
async function usdRate(get = url => axios.get(url, { timeout: 20000, responseType: 'text' })) {
  const xml = String((await get('https://www.nbkr.kg/XML/daily.xml')).data);
  const date = xml.match(/<CurrencyRates[^>]*Date="(\d{2})\.(\d{2})\.(\d{4})"/), usd = xml.match(/ISOCode="USD"[\s\S]*?<Nominal>(\d+)<\/Nominal>\s*<Value>([\d.,]+)<\/Value>/);
  const rate = usd && Number(usd[2].replace(',', '.')) / Number(usd[1]);
  if (!date || !(rate > 1)) throw new Error('Нацбанк: курс не прочитан');
  return { rate, date: `${date[3]}-${date[2]}-${date[1]}` };
}

module.exports = { connect, rowOf, usdRate };
