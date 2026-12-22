import {
  siAdroll, siAlibabadotcom, siAllegro, siApple, siBaidu, siEbay, siEtsy, siGoogleads, siGoogledisplayandvideo360, siGrab,
  siInstacart, siKakao, siLine, siMeta, siNaver, siNetflix, siNextdoor, siPaytm, siPinterest, siQuora, siRakuten, siReddit, siRoku,
  siShopee, siSinaweibo, siSnapchat, siSpotify, siSwiggy, siTarget, siTelegram, siTiktok, siTwitch, siUnity, siVk, siWechat, siX,
  siXiaohongshu, siZalando, siZomato, type SimpleIcon,
} from 'simple-icons';

const ICONS: Record<string, SimpleIcon> = {
  meta: siMeta, google: siGoogleads, x: siX, snapchat: siSnapchat, pinterest: siPinterest, reddit: siReddit, quora: siQuora,
  tiktok: siTiktok, apple: siApple, spotify: siSpotify, telegram: siTelegram, netflix: siNetflix, twitch: siTwitch,
  dv360: siGoogledisplayandvideo360, adroll: siAdroll, unity: siUnity, zomato: siZomato, swiggy: siSwiggy, paytm: siPaytm,
  target: siTarget, instacart: siInstacart, roku: siRoku, nextdoor: siNextdoor, ebay: siEbay, etsy: siEtsy, zalando: siZalando,
  allegro: siAllegro, baidu: siBaidu, tencent: siWechat, alibaba: siAlibabadotcom, xiaohongshu: siXiaohongshu, weibo: siSinaweibo,
  line: siLine, rakuten: siRakuten, naver: siNaver, kakao: siKakao, shopee: siShopee, grab: siGrab, vk: siVk,
};
/** Brands without a freely licensed icon get a monogram in their own colour. */
const COLORS: Record<string, string> = {
  linkedin: '0A66C2', microsoft: '0078D4', openai: '0D0D0D', amazon: 'E47911', flipkart: '2874F0', jiohotstar: '1F2B8C', inmobi: '0B5FFF',
  sharechat: 'E8571C', meesho: '9F2089', myntra: 'E72744', blinkit: 'B58A00', phonepe: '5F259F', truecaller: '0087FF', ttd: '0099FA',
  criteo: 'F0642E', taboola: '004B8D', outbrain: 'EE6513', applovin: '0F6F8F', walmart: '0053E2', yahoo: '6001D2', seznam: 'CC0000',
  oceanengine: '2A55E5', yahoojapan: 'FF0033', lazada: '0F146D', mercadolibre: '2D3277', noon: '8A7A00', trendyol: 'F27A1A', yandex: 'FC3F1D',
};

function darkInk(hex: string): boolean {
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
  return 0.299 * r + 0.587 * g + 0.114 * b > 175;
}

export function Logo({ id, name, size = 44 }: { id: string; name: string; size?: number }) {
  const icon = ICONS[id];
  const hex = icon?.hex ?? COLORS[id] ?? '47605A';
  return (
    <span className="logo" aria-hidden style={{ width: size, height: size, background: `#${hex}`, color: darkInk(hex) ? '#111' : '#fff', fontSize: size * 0.42 }}>
      {icon ? <svg viewBox="0 0 24 24" width={size * 0.54} height={size * 0.54} fill="currentColor"><path d={icon.path} /></svg> : name.replace(/^The /, '')[0]}
    </span>
  );
}

export function Puppy({ size = 34 }: { size?: number }) {
  return <img className="puppy-icon" src="/brand/icon-64.png" srcSet="/brand/icon-64.png 1x, /brand/icon-192.png 3x" width={size} height={size} alt="" />;
}

/** The Puppy Ads AI logo: the app icon with the "Puppy Ads AI by CodeBegun" wordmark.
 * tone "auto" follows the light or dark theme; "light" is for forest-green backgrounds. */
export function BrandLockup({ size = 36, tone = 'auto' }: { size?: number; tone?: 'auto' | 'light' }) {
  const h = Math.round(size * 0.82);
  const w = Math.round(h * 612 / 144);
  return (
    <span className={`lockup lockup-${tone}`} role="img" aria-label="Puppy Ads AI by CodeBegun">
      <Puppy size={size} />
      {tone === 'auto' && <img className="wm-dark" src="/brand/wordmark.png" width={w} height={h} alt="" />}
      <img className="wm-light" src="/brand/wordmark-light.png" width={w} height={h} alt="" />
    </span>
  );
}
