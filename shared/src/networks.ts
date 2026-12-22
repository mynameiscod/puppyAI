/**
 * Curated directory of advertising networks.
 *
 * `status` is about Puppy ("live" = the connector exists in this codebase), not about the network.
 * `india` is an editorial note on whether an advertiser in India can normally use the network to reach
 * people in India. Reviewed December 2026; availability changes, so confirm with the network before a launch.
 */
export type NetworkStatus = 'live' | 'next' | 'planned';
export type IndiaFit = 'strong' | 'available' | 'limited' | 'unavailable';
export type Category =
  | 'search' | 'social' | 'video' | 'programmatic' | 'native' | 'commerce'
  | 'mobile' | 'messaging' | 'audio' | 'ai';
export type Region =
  | 'global' | 'india' | 'north-america' | 'europe' | 'china' | 'east-asia'
  | 'southeast-asia' | 'latin-america' | 'mena' | 'cis';

export interface Network {
  id: string;
  name: string;
  blurb: string;
  category: Category;
  region: Region;
  india: IndiaFit;
  status: NetworkStatus;
  site: string;
}

export const CATEGORY_LABELS: Record<Category, string> = {
  search: 'Search', social: 'Social', video: 'Video and TV', programmatic: 'Programmatic',
  native: 'Native', commerce: 'Shopping and retail', mobile: 'Mobile apps', messaging: 'Messaging',
  audio: 'Audio', ai: 'AI assistants',
};

export const REGION_LABELS: Record<Region, string> = {
  global: 'Worldwide', india: 'India', 'north-america': 'North America', europe: 'Europe',
  china: 'China', 'east-asia': 'Japan and Korea', 'southeast-asia': 'Southeast Asia',
  'latin-america': 'Latin America', mena: 'Middle East', cis: 'Russia and CIS',
};

export const INDIA_LABELS: Record<IndiaFit, string> = {
  strong: 'Strong in India', available: 'Works in India', limited: 'Limited in India', unavailable: 'Not for India',
};

type Row = [id: string, name: string, blurb: string, category: Category, region: Region, india: IndiaFit, site: string, status?: NetworkStatus];

const rows: Row[] = [
  // Worldwide
  ['meta', 'Meta Ads', 'Facebook, Instagram, Messenger and click-to-WhatsApp ads', 'social', 'global', 'strong', 'business.facebook.com', 'live'],
  ['google', 'Google Ads', 'Search, YouTube, Display, Demand Gen and Performance Max', 'search', 'global', 'strong', 'ads.google.com', 'live'],
  ['linkedin', 'LinkedIn Ads', 'Reach professionals by role, company and industry', 'social', 'global', 'strong', 'business.linkedin.com', 'next'],
  ['microsoft', 'Microsoft Advertising', 'Bing search and Microsoft audience placements', 'search', 'global', 'available', 'about.ads.microsoft.com', 'next'],
  ['openai', 'ChatGPT Ads', 'Ads inside ChatGPT answers', 'ai', 'global', 'available', 'ads.openai.com', 'live'],
  ['amazon', 'Amazon Ads', 'Sponsored products, display and streaming video', 'commerce', 'global', 'strong', 'advertising.amazon.com'],
  ['x', 'X Ads', 'Promoted posts and trends on X', 'social', 'global', 'available', 'ads.x.com'],
  ['snapchat', 'Snapchat Ads', 'Snap, Story and AR lens ads for younger audiences', 'social', 'global', 'strong', 'forbusiness.snapchat.com'],
  ['pinterest', 'Pinterest Ads', 'Visual discovery ads for shopping and ideas', 'social', 'global', 'limited', 'ads.pinterest.com'],
  ['reddit', 'Reddit Ads', 'Ads in interest communities and conversations', 'social', 'global', 'available', 'business.reddithelp.com'],
  ['quora', 'Quora Ads', 'Reach people while they research a question', 'social', 'global', 'strong', 'quoraforbusiness.com'],
  ['tiktok', 'TikTok Ads', 'Short-video ads. The app is blocked in India', 'video', 'global', 'unavailable', 'ads.tiktok.com'],
  ['apple', 'Apple Ads', 'Promote apps in App Store search', 'mobile', 'global', 'available', 'ads.apple.com'],
  ['spotify', 'Spotify Ads', 'Audio and video ads between songs and podcasts', 'audio', 'global', 'available', 'ads.spotify.com'],
  ['telegram', 'Telegram Ads', 'Sponsored messages in public channels', 'messaging', 'global', 'available', 'ads.telegram.org'],
  ['netflix', 'Netflix Ads', 'Streaming TV ads in ad-supported markets', 'video', 'global', 'unavailable', 'netflix.com'],
  ['twitch', 'Twitch Ads', 'Live-stream video ads for gaming audiences', 'video', 'global', 'limited', 'twitchadvertising.tv'],
  ['dv360', 'Display & Video 360', 'Google’s enterprise programmatic buying platform', 'programmatic', 'global', 'available', 'marketingplatform.google.com'],
  ['ttd', 'The Trade Desk', 'Independent programmatic buying platform', 'programmatic', 'global', 'available', 'thetradedesk.com'],
  ['criteo', 'Criteo', 'Retargeting and commerce media', 'programmatic', 'global', 'available', 'criteo.com'],
  ['adroll', 'AdRoll', 'Retargeting across web, social and email', 'programmatic', 'global', 'available', 'adroll.com'],
  ['taboola', 'Taboola', 'Recommended content on publisher sites', 'native', 'global', 'strong', 'taboola.com'],
  ['outbrain', 'Outbrain', 'Native and video placements on news sites', 'native', 'global', 'available', 'outbrain.com'],
  ['applovin', 'AppLovin', 'App install and commerce ads in mobile games', 'mobile', 'global', 'available', 'applovin.com'],
  ['unity', 'Unity Ads', 'Rewarded and video ads in mobile games', 'mobile', 'global', 'available', 'unity.com'],
  // India
  ['flipkart', 'Flipkart Ads', 'Sponsored listings and display on Flipkart', 'commerce', 'india', 'strong', 'advertising.flipkart.com'],
  ['jiohotstar', 'JioHotstar Ads', 'Cricket, live sport and streaming video', 'video', 'india', 'strong', 'hotstar.com'],
  ['inmobi', 'InMobi', 'Mobile in-app and lock-screen advertising', 'mobile', 'india', 'strong', 'inmobi.com'],
  ['sharechat', 'ShareChat and Moj Ads', 'Regional-language social and short video', 'social', 'india', 'strong', 'sharechat.com'],
  ['meesho', 'Meesho Ads', 'Promoted catalogues for value shoppers', 'commerce', 'india', 'strong', 'supplier.meesho.com'],
  ['myntra', 'Myntra Ads', 'Fashion and beauty brand placements', 'commerce', 'india', 'strong', 'myntra.com'],
  ['zomato', 'Zomato Ads', 'Promoted listings for restaurants', 'commerce', 'india', 'strong', 'zomato.com'],
  ['swiggy', 'Swiggy Ads', 'Food delivery and Instamart placements', 'commerce', 'india', 'strong', 'swiggy.com'],
  ['blinkit', 'Blinkit Ads', 'Sponsored products in quick commerce', 'commerce', 'india', 'strong', 'blinkit.com'],
  ['paytm', 'Paytm Ads', 'Display and reward placements in the Paytm app', 'mobile', 'india', 'strong', 'paytm.com'],
  ['phonepe', 'PhonePe Ads', 'Placements inside the PhonePe payments app', 'mobile', 'india', 'strong', 'phonepe.com'],
  ['truecaller', 'Truecaller Ads', 'Caller ID and in-app display placements', 'mobile', 'india', 'strong', 'ads.truecaller.com'],
  // North America
  ['walmart', 'Walmart Connect', 'Search and display across Walmart', 'commerce', 'north-america', 'unavailable', 'walmartconnect.com'],
  ['target', 'Target Roundel', 'Retail media across Target', 'commerce', 'north-america', 'unavailable', 'roundel.com'],
  ['instacart', 'Instacart Ads', 'Sponsored grocery products', 'commerce', 'north-america', 'unavailable', 'instacart.com'],
  ['roku', 'Roku Ads', 'Connected TV advertising', 'video', 'north-america', 'unavailable', 'advertising.roku.com'],
  ['yahoo', 'Yahoo DSP', 'Programmatic buying across web and TV', 'programmatic', 'north-america', 'limited', 'yahooinc.com'],
  ['nextdoor', 'Nextdoor Ads', 'Neighbourhood-level local advertising', 'social', 'north-america', 'unavailable', 'business.nextdoor.com'],
  ['ebay', 'eBay Advertising', 'Promoted listings for eBay sellers', 'commerce', 'north-america', 'limited', 'ebayads.com'],
  ['etsy', 'Etsy Ads', 'Promoted listings for handmade sellers', 'commerce', 'north-america', 'limited', 'etsy.com'],
  // Europe
  ['zalando', 'Zalando ZMS', 'Fashion retail media in Europe', 'commerce', 'europe', 'unavailable', 'zms.zalando.com'],
  ['allegro', 'Allegro Ads', 'Marketplace ads in Poland', 'commerce', 'europe', 'unavailable', 'ads.allegro.pl'],
  ['seznam', 'Seznam Sklik', 'Search and display in Czechia', 'search', 'europe', 'unavailable', 'sklik.cz'],
  // China
  ['baidu', 'Baidu Ads', 'China’s search engine', 'search', 'china', 'unavailable', 'baidu.com'],
  ['tencent', 'Tencent Ads', 'WeChat, QQ and Tencent Video', 'messaging', 'china', 'unavailable', 'e.qq.com'],
  ['oceanengine', 'Ocean Engine', 'Douyin and Toutiao advertising', 'video', 'china', 'unavailable', 'oceanengine.com'],
  ['alibaba', 'Alibaba Alimama', 'Taobao and Tmall marketplace ads', 'commerce', 'china', 'unavailable', 'alimama.com'],
  ['xiaohongshu', 'Xiaohongshu (RedNote)', 'Lifestyle and product discovery', 'social', 'china', 'unavailable', 'xiaohongshu.com'],
  ['weibo', 'Weibo Ads', 'Social feed and trending placements', 'social', 'china', 'unavailable', 'weibo.com'],
  // Japan and Korea
  ['line', 'LINE Ads', 'Messaging app ads in Japan, Thailand and Taiwan', 'messaging', 'east-asia', 'unavailable', 'linebiz.com'],
  ['yahoojapan', 'Yahoo! JAPAN Ads', 'Search and display in Japan', 'search', 'east-asia', 'unavailable', 'ads-promo.yahoo.co.jp'],
  ['rakuten', 'Rakuten Ads', 'Marketplace advertising in Japan', 'commerce', 'east-asia', 'unavailable', 'rakuten.co.jp'],
  ['naver', 'Naver Ads', 'Korea’s search and shopping portal', 'search', 'east-asia', 'unavailable', 'searchad.naver.com'],
  ['kakao', 'Kakao Moment', 'KakaoTalk and Daum placements', 'messaging', 'east-asia', 'unavailable', 'moment.kakao.com'],
  // Southeast Asia
  ['shopee', 'Shopee Ads', 'Marketplace search and discovery ads', 'commerce', 'southeast-asia', 'unavailable', 'shopee.com'],
  ['lazada', 'Lazada Sponsored Solutions', 'Marketplace advertising across six countries', 'commerce', 'southeast-asia', 'unavailable', 'lazada.com'],
  ['grab', 'GrabAds', 'Ride, food and payment app placements', 'mobile', 'southeast-asia', 'unavailable', 'grab.com'],
  // Latin America
  ['mercadolibre', 'Mercado Ads', 'Marketplace and payments audience', 'commerce', 'latin-america', 'unavailable', 'ads.mercadolibre.com'],
  // Middle East
  ['noon', 'noon Ads', 'Marketplace ads in UAE, Saudi Arabia and Egypt', 'commerce', 'mena', 'unavailable', 'noon.com'],
  ['trendyol', 'Trendyol Ads', 'Marketplace ads in Türkiye', 'commerce', 'mena', 'unavailable', 'trendyol.com'],
  // Russia and CIS
  ['yandex', 'Yandex Direct', 'Search and display', 'search', 'cis', 'unavailable', 'direct.yandex.com'],
  ['vk', 'VK Ads', 'Social network advertising', 'social', 'cis', 'unavailable', 'ads.vk.com'],
];

export const NETWORKS: Network[] = rows.map(([id, name, blurb, category, region, india, site, status = 'planned']) => ({
  id, name, blurb, category, region, india, status, site: `https://${site}`,
}));

export const LIVE_NETWORKS = ['meta', 'google', 'openai'] as const;
export type LiveNetwork = (typeof LIVE_NETWORKS)[number];
/** Networks connected by pasting a read-only key from the network, not by signing in. */
export const KEY_NETWORKS: readonly LiveNetwork[] = ['openai'];
export const connectsWithKey = (id: string) => KEY_NETWORKS.includes(id as LiveNetwork);
export const isLiveNetwork = (v: unknown): v is LiveNetwork => LIVE_NETWORKS.includes(v as LiveNetwork);
export const networkName = (id: string) => NETWORKS.find((n) => n.id === id)?.name ?? id;
