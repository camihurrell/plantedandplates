import { randomUUID } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import Stripe from 'stripe';
import { sql, ensureSchema, ensureProfile } from './db.mjs';
import { FREE_RECIPES, DAILY_PAID_RECIPES, cleanText, ingredientList, validPreferences, recipeSchema, recipeCollectionSchema, dessertCollectionSchema, farmDirectorySchema, validateRecipeCollection, validateDessertCollection, validateFarmDirectory, farmRows } from './domain.mjs';

const APP_URL = process.env.APP_URL || 'https://plantedandplates.vercel.app';
let keySet, keySetUrl, stripeClient;

// Vercel can serve the same production deployment through more than one alias.
// Accept only configured Vercel hostnames and the project's known stable alias;
// do not broadly trust arbitrary *.vercel.app origins.
function originOf(value) {
  if (!value) return null;
  try {
    const url = new URL(value.includes('://') ? value : 'https://' + value);
    return ['https:', 'http:'].includes(url.protocol) ? url.origin : null;
  } catch { return null; }
}
export function isAllowedOrigin(origin, env = process.env) {
  if (!origin) return true;
  const requestOrigin = originOf(origin);
  if (!requestOrigin) return false;
  const allowed = new Set([
    originOf(env.APP_URL || APP_URL),
    'https://plantedandplates-plated-and-planted.vercel.app',
    'http://localhost:5173'
  ].filter(Boolean));
  for (const name of ['VERCEL_URL', 'VERCEL_PROJECT_PRODUCTION_URL', 'VERCEL_BRANCH_URL']) {
    const configuredOrigin = originOf(env[name]);
    if (configuredOrigin) allowed.add(configuredOrigin);
  }
  return allowed.has(requestOrigin);
}
export function appOriginForRequest(req, env = process.env) {
  const requestOrigin = originOf(req.headers.origin);
  if (requestOrigin && isAllowedOrigin(requestOrigin, env)) return requestOrigin;
  const deploymentOrigin = originOf(env.VERCEL_URL);
  if (deploymentOrigin) return deploymentOrigin;
  return originOf(env.APP_URL || APP_URL) || APP_URL;
}
export class HttpError extends Error { constructor(status,message,code='REQUEST_FAILED'){super(message);this.status=status;this.code=code;} }
export function stripeConfiguration(env = process.env) {
  const secretKey = env.STRIPE_SECRET_KEY || '';
  const secretMode = secretKey.match(/^(?:sk|rk)_(test|live)_/)?.[1] || null;
  const checkout = Boolean(secretMode && env.STRIPE_PRICE_ID);
  const webhook = Boolean(env.STRIPE_WEBHOOK_SECRET);
  return { checkout, webhook, payments: checkout && webhook, mode: checkout ? secretMode : null };
}
function stripe() {
  if (!process.env.STRIPE_SECRET_KEY) throw new HttpError(503,'Checkout is temporarily unavailable. Please try again later.','PAYMENTS_NOT_CONFIGURED');
  return stripeClient ||= new Stripe(process.env.STRIPE_SECRET_KEY);
}
export async function authenticate(req) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
  if (!token || token.length > 12000) throw new HttpError(401,'Please log in to use your kitchen.','LOGIN_REQUIRED');
  const base = (process.env.NEON_AUTH_BASE_URL || process.env.VITE_NEON_AUTH_URL || '').replace(/\/$/,'');
  if (!base) throw new HttpError(503,'Account service is temporarily unavailable.','AUTH_NOT_CONFIGURED');
  try {
    const origin = new URL(base).origin;
    const jwksUrl = process.env.NEON_AUTH_JWKS_URL || base+'/.well-known/jwks.json';
    if (!keySet || keySetUrl !== jwksUrl) {
      keySet = createRemoteJWKSet(new URL(jwksUrl),{timeoutDuration:8000});
      keySetUrl = jwksUrl;
    }
    // Neon Managed Auth user JWTs are EdDSA-signed and identified by issuer.
    // They do not necessarily include an audience claim. If one is present,
    // still enforce it rather than accepting a token for another audience.
    const { payload } = await jwtVerify(token,keySet,{issuer:origin,algorithms:['EdDSA']});
    if (payload.aud !== undefined) {
      const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
      if (!audiences.includes(origin)) throw new Error('Invalid token audience');
    }
    if (!payload.sub || typeof payload.email !== 'string' || payload.role === 'anonymous' || payload.banned) throw new Error('Not an account');
    return { id:payload.sub,email:payload.email,name:cleanText(payload.name,100) };
  } catch { throw new HttpError(401,'Your session has expired. Please log in again.','LOGIN_REQUIRED'); }
}
export async function rawBody(req,limit=100000) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body);
  const chunks=[];let length=0;
  for await (const chunk of req) { length+=chunk.length; if(length>limit) throw new HttpError(413,'That request is too large.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function body(req) {
  if (req.body && typeof req.body==='object' && !Buffer.isBuffer(req.body)) {
    if(JSON.stringify(req.body).length>100000) throw new HttpError(413,'That request is too large.');
    return req.body;
  }
  try { const data=await rawBody(req);return data.length?JSON.parse(data.toString()):{}; }
  catch(e){if(e.status)throw e;throw new HttpError(400,'Please check the information you entered.');}
}
async function reserve(userId,bucket,limit) {
  if(limit<=0)throw new HttpError(429,'A $10/month Kitchen Pass is required to generate recipes. Please subscribe to continue.','USAGE_LIMIT');
  const db=sql();
  const rows=await db`INSERT INTO pp_usage(user_id,bucket,calls) VALUES (${userId},${bucket},1) ON CONFLICT(user_id,bucket) DO UPDATE SET calls=pp_usage.calls+1 WHERE pp_usage.calls<${limit} RETURNING calls`;
  if(!rows.length) throw new HttpError(429,'You’ve reached the limit for this feature. Please try again later.','USAGE_LIMIT');
}
async function release(userId,bucket) { const db=sql(); await db`UPDATE pp_usage SET calls=GREATEST(calls-1,0) WHERE user_id=${userId} AND bucket=${bucket}`; }
export function quota(profile,now=new Date()) {
  return profile.paid || profile.is_demo ? {bucket:'recipes:day:'+now.toISOString().slice(0,10),limit:DAILY_PAID_RECIPES} : {bucket:'recipes:free',limit:FREE_RECIPES};
}
async function profileData(profile) {
  const db=sql(), q=quota(profile);
  const usage=await db`SELECT calls FROM pp_usage WHERE user_id=${profile.user_id} AND bucket=${q.bucket}`;
  const subscriptions=await db`SELECT status,current_period_end,cancel_at_period_end FROM pp_subscriptions WHERE user_id=${profile.user_id} AND status IN ('active','trialing','past_due','unpaid') ORDER BY updated_at DESC LIMIT 1`;
  return {name:profile.name,email:profile.email,paid:profile.paid || profile.is_demo,demo:profile.is_demo,subscriptionActive:subscriptions.length>0,subscription:subscriptions[0]||null,pantry:profile.pantry,preferences:profile.preferences,remaining:Math.max(0,q.limit-(usage[0]?.calls||0)),limit:q.limit};
}
async function createRecipe(user,profile,data,dessertsOnly=false) {
  if(!process.env.OPENAI_API_KEY) throw new HttpError(503,'The recipe kitchen is temporarily unavailable. Please try again later.','AI_NOT_CONFIGURED');
  const pantry=ingredientList(data.ingredients);
  if(!pantry.length && !dessertsOnly) throw new HttpError(400,'Add at least one ingredient to start cooking.');
  const preferences=validPreferences(data),q=quota(profile),db=sql();
  try {await reserve(user.id,q.bucket,q.limit);}catch(e){if(e.code==='USAGE_LIMIT' && !profile.paid && !profile.is_demo)throw new HttpError(402,'A $10/month Kitchen Pass is required to generate recipes. Please subscribe to continue.','UPGRADE_REQUIRED');throw e;}
  let stored=false;
  try {
    const response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.OPENAI_API_KEY},signal:AbortSignal.timeout(40000),
      body:JSON.stringify({model:process.env.OPENAI_MODEL || 'gpt-4.1-mini',store:false,max_output_tokens:14000,
        instructions:dessertsOnly?'You are the dessert chef for Planted & Plated. Create exactly 3 or 4 distinct dessert recipes, all with collection=dessert. This is a standalone dessert request, not a meal plan. Use optional ingredients supplied by the user when provided, but do not require them; otherwise suggest a varied mix of simple treats, fruit desserts, baked desserts and special-occasion sweets. Respect dietary preferences and excluded ingredients. Scale quantities for requested servings. Show realistic total preparation and cooking time, exact quantities, clear steps, temperatures and doneness cues. Clearly mark which ingredients are supplied and list all missing ingredients with quantities. Include a useful flavor tip. Return only the specified JSON object.':`You are the experienced home cook behind Planted & Plated. Create a varied collection of 3 to 9 distinct, practical savory recipes. Include 1 to 4 pantry recipes (collection=pantry): build around supplied ingredients and require no more than two additional shopping-list ingredients each. Include exactly 2 shopping recipes (collection=shopping): appealing dishes using the pantry plus three to eight worthwhile ingredients to buy. ${preferences.includeSlow?'Include 1 to 3 longer recipes (collection=slow), more involved meals taking 91 to 240 minutes total, suitable for a relaxed weekend.':'Do not include slow recipes.'} Keep every recipe distinct and useful, not minor variations. Respect all dietary preferences and exclusions, scale exact quantities for requested servings, and never assume unlisted ingredients are in the pantry. The preferred time applies to everyday pantry and shopping recipes; when it is over 90 minutes, also include longer weekend recipes. Mark every ingredient not supplied in the pantry as fromPantry=false, including oil, salt and spices unless listed. shoppingList must contain missing items with quantities. Give exact, realistic prep and cooking steps, temperatures and doneness cues. Flavor should come from good technique, balance and texture. Include a useful flavor tip. Seasonal advice must be conditional on local season, not invented availability. Never invent farms or claim any farm stocks an item. Keep recipes realistic and food-safe. No medical, nutritional, allergy-free or tested-recipe guarantees. Return only the specified JSON object.`,
        input:JSON.stringify({pantry,...preferences,request:cleanText(data.request,500),location:cleanText(data.location,160),month:new Date().toLocaleString('en-US',{month:'long'})}),
        text:{format:{type:'json_schema',name:dessertsOnly?'planted_and_plated_desserts':'farm_to_table_recipe_collection',strict:true,schema:dessertsOnly?dessertCollectionSchema:recipeCollectionSchema}}
      })
    });
    if(!response.ok) {
      let providerError={};
      try { const payload=await response.json(); providerError=payload?.error||{}; } catch {}
      const providerCode=typeof providerError.code==='string'?providerError.code:null;
      const providerMessage=typeof providerError.message==='string'?providerError.message.slice(0,240):null;
      console.error('OpenAI request failed',JSON.stringify({
        status:response.status,
        type:typeof providerError.type==='string'?providerError.type:null,
        code:providerCode,
        message:typeof providerError.message==='string'?providerError.message.slice(0,500):null,
        model:process.env.OPENAI_MODEL||'gpt-4.1-mini'
      }));
      const detail=[providerCode,providerMessage].filter(Boolean).join(': ');
      throw new HttpError(502,'OpenAI rejected the recipe request ('+response.status+')'+(detail?': '+detail:'')+'. Check the server logs for full details.','AI_PROVIDER_ERROR');
    }
    const result=await response.json();
    if(result.status==='incomplete') throw new Error('Incomplete model output');
    const text=result.output?.flatMap(item=>item.content||[]).filter(c=>c.type==='output_text').map(c=>c.text).join('');
    const collection=dessertsOnly?validateDessertCollection(JSON.parse(text)):validateRecipeCollection(JSON.parse(text),{includeSlow:preferences.includeSlow,includeDesserts:false});
    const createdAt=new Date().toISOString();
    const records=collection.map(recipe=>({id:randomUUID(),recipe,saved:false,created_at:createdAt}));
    await db.transaction(records.map(record=>db`INSERT INTO pp_recipes(id,user_id,recipe) VALUES (${record.id},${user.id},${JSON.stringify(record.recipe)}::jsonb)`));
    stored=true;
    return records;
  } finally {if(!stored) await release(user.id,q.bucket).catch(()=>{});}
}
async function cached(key) {const db=sql();const rows=await db`SELECT value FROM pp_cache WHERE key=${key} AND expires_at>now()`;return rows[0]?.value;}
async function cache(key,value,seconds) {const db=sql();await db`INSERT INTO pp_cache(key,value,expires_at) VALUES (${key},${JSON.stringify(value)}::jsonb,now()+(${seconds}*interval '1 second')) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,expires_at=EXCLUDED.expires_at`;}
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.nchc.org.tw/api/interpreter'
];

// Query a small batch at a time: one slow public mirror must not hold up the
// whole farm finder, and we avoid sending the same OSM query to every mirror.
async function fetchFarmData(query) {
  const failures = [];
  const batchSize = 2;
  for (let offset = 0; offset < OVERPASS_ENDPOINTS.length; offset += batchSize) {
    const batch = OVERPASS_ENDPOINTS.slice(offset, offset + batchSize);
    const controllers = batch.map(() => new AbortController());
    const attempts = batch.map(async (endpoint, index) => {
      const host = new URL(endpoint).host;
      try {
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'PlantedAndPlated/1.0 (' + APP_URL + ')'
          },
          body: new URLSearchParams({ data: query }),
          signal: AbortSignal.any([controllers[index].signal, AbortSignal.timeout(9000)])
        });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const result = await response.json();
        if (result.remark) throw new Error('query rejected: ' + String(result.remark).slice(0, 180));
        if (!Array.isArray(result.elements)) throw new Error('invalid response');
        return result;
      } catch (error) {
        const reason = error.name === 'TimeoutError' ? 'timed out after 9s' :
          error.name === 'AbortError' ? 'cancelled after another provider responded' :
          String(error.message || error.name || 'request failed').slice(0, 220);
        failures.push(host + ': ' + reason);
        throw error;
      }
    });
    try {
      const result = await Promise.any(attempts);
      controllers.forEach(controller => controller.abort());
      await Promise.allSettled(attempts);
      return result;
    } catch {
      await Promise.allSettled(attempts);
    }
  }
  console.error('All farm map providers failed', { failures, providerCount: OVERPASS_ENDPOINTS.length });
  throw new HttpError(502, 'The farm map providers are unavailable right now. Please try again shortly.', 'FARM_SEARCH_UNAVAILABLE');
}
// Convert Photon search results into the same OSM element shape used by farmRows.
export function photonFarmElements(features) {
  return (Array.isArray(features) ? features : []).flatMap(feature => {
    const properties = feature?.properties || {};
    const coordinates = feature?.geometry?.coordinates;
    const name = cleanText(properties.name, 160);
    const [lon, lat] = Array.isArray(coordinates) ? coordinates : [];
    const isFarmShop = properties.osm_key === 'shop' && properties.osm_value === 'farm';
    const isFarmMarket = properties.osm_key === 'amenity' && properties.osm_value === 'marketplace' && /farm|grower|market/i.test(name);
    const isOrchard = properties.osm_key === 'landuse' && ['orchard','vineyard'].includes(properties.osm_value);
    const isProduceShop = properties.osm_key === 'shop' && properties.osm_value === 'greengrocer';
    const rawType = properties.osm_type;
    const type = rawType === 'N' ? 'node' : rawType === 'W' ? 'way' : rawType === 'R' ? 'relation' : rawType;
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lon) || !properties.osm_id || !['node','way','relation'].includes(type) || (!isFarmShop && !isFarmMarket && !isOrchard && !isProduceShop)) return [];
    const tags = {
      name,
      ...(isFarmShop || isProduceShop ? { shop: properties.osm_value } : {}),
      ...(isFarmMarket ? { amenity: 'marketplace' } : {}),
      ...(isOrchard ? { landuse: properties.osm_value } : {}),
      website: properties.website,
      opening_hours: properties.opening_hours,
      'addr:street': properties.street,
      'addr:city': properties.city,
      'addr:postcode': properties.postcode,
      produce: properties.produce,
      products: properties.products
    };
    return [{ type, id: properties.osm_id, lat, lon, tags }];
  });
}

// Photon is a separate OpenStreetMap-backed search service, used when public
// Overpass mirrors reject or time out on requests from serverless deployments.
async function fetchPhotonFarmData(center) {
  const terms = ['farm', 'farmers market', 'farm shop', 'orchard', 'produce market'];
  const responses = await Promise.allSettled(terms.map(async term => {
    const params = new URLSearchParams({ q: term, lat: String(center.lat), lon: String(center.lon), limit: '25', lang: 'en' });
    const response = await fetch('https://photon.komoot.io/api/?' + params, {
      headers: { 'User-Agent': 'PlantedAndPlated/1.0 (' + APP_URL + ')', 'Accept': 'application/geo+json' },
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error('Photon HTTP ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.features)) throw new Error('Photon returned an invalid feature collection');
    return data.features;
  }));
  const successful = responses.filter(result => result.status === 'fulfilled');
  if (!successful.length) {
    console.error('Photon farm search fallback failed', { failures: responses.map(result => String(result.reason?.message || 'request failed').slice(0, 160)) });
    throw new HttpError(502, 'Local farm search providers are temporarily unavailable. Please try again shortly.', 'FARM_SEARCH_UNAVAILABLE');
  }
  return successful.flatMap(result => result.value);
}

function farmWebSources(result) {
  const output=Array.isArray(result?.output)?result.output:[];
  return output.flatMap(item=>Array.isArray(item.content)?item.content:[])
    .flatMap(content=>Array.isArray(content.annotations)?content.annotations:[])
    .filter(annotation=>annotation.type==='url_citation'&&(annotation.url||annotation.url_citation?.url))
    .map(annotation=>({url:annotation.url||annotation.url_citation.url,title:cleanText(annotation.title||annotation.url_citation?.title,180)}))
    .filter(source=>/^https?:\/\//i.test(source.url))
    .filter((source,index,array)=>array.findIndex(other=>other.url===source.url)===index)
    .slice(0,30);
}
async function researchFarmDirectory(center,radius) {
  const empty={summary:'Website research is temporarily unavailable. You can still explore the mapped farms and markets below.',farms:[],sources:[],checkedAt:new Date().toISOString()};
  if(!process.env.OPENAI_API_KEY)return empty;
  try {
    const response=await fetch('https://api.openai.com/v1/responses',{
      method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+process.env.OPENAI_API_KEY},
      signal:AbortSignal.timeout(35000),
      body:JSON.stringify({
        model:process.env.FARM_RESEARCH_MODEL||'gpt-4.1-mini',
        store:false,
        max_output_tokens:3500,
        tools:[{type:'web_search',search_context_size:'low'}],
        tool_choice:'required',
        instructions:'You are the local food researcher for Planted & Plated. Build a broad, useful directory of local farms and food producers. Do not match a recipe or ingredient list. Search the live web and prioritize official farm websites, official market pages, CSA pages, product catalogues, seasonal harvest pages, and local government or trusted regional food directories. Include a varied mix of farms, farm stands, orchards, dairies, ranches, CSAs, farmers markets, co-ops and food hubs, and small local producers. Include a business only when you can find a source that supports its name and local connection. Prefer sources that describe what the business generally grows, raises, makes, sells, or distributes. Summarize broad product categories rather than exact ingredient matches. Include seasonal information only when a source states it; never infer current stock, open status, certification, farming methods, or season dates. If current seasonal availability is not published, say that clearly. Do not invent a website. Return concise useful entries and source URLs for each one.',
        input:`Find local farms and the wider local food community within approximately ${radius} miles of ${center.name}. Use the radius as a geographic guide, not an exact-stock filter. Include relevant nearby communities inside that area. Return up to 8 distinct businesses or markets. For each give the official website when found, the town and street address when published, a short plain-language description, broad product or service categories, and sourced seasonal notes. If a source is a market or food hub rather than a farm, label it accurately. If a business is a little outside the radius but serves this area, omit it rather than stretching the geography.`,
        text:{format:{type:'json_schema',name:'planted_and_plated_local_farm_directory',strict:true,schema:farmDirectorySchema}}
      })
    });
    if(!response.ok){
      const payload=await response.json().catch(()=>({}));
      console.error('Farm website research request failed',{status:response.status,code:payload?.error?.code||null,message:cleanText(payload?.error?.message,180)});
      return empty;
    }
    const result=await response.json();
    if(result.status==='incomplete')throw new Error('Incomplete farm research response');
    const outputText=(result.output||[]).flatMap(item=>item.content||[]).filter(item=>item.type==='output_text').map(item=>item.text).join('');
    if(!outputText)throw new Error('Farm research returned no structured result');
    const directory=validateFarmDirectory(JSON.parse(outputText));
    const sources=farmWebSources(result);
    const cited=new Set(sources.map(s=>{try{return new URL(s.url).href;}catch{return '';}}));
    const farms=directory.farms.map(farm=>({...farm,sourceUrls:farm.sourceUrls.filter(url=>cited.has(url)),website:cited.has(farm.website)?farm.website:null})).filter(farm=>farm.sourceUrls.length);
    return {...directory,summary:farms.length?directory.summary:'No source-backed website profiles were returned; coverage is incomplete.',farms,sources,checkedAt:new Date().toISOString()};
  } catch(error) {
    console.warn('Farm website research unavailable',{message:cleanText(error?.message||'Research failed',180)});
    return empty;
  }
}
async function farmSearch(user,data) {
  const location=cleanText(data.location,160),radius=Number(data.radius);
  if(!location || ![10,25,50,100].includes(radius)) throw new HttpError(400,'Enter a city and state or ZIP code, and choose a search distance.');
  await reserve(user.id,'farms:'+new Date().toISOString().slice(0,13),30);
  const geoKey='geo:'+location.toLowerCase();let center=await cached(geoKey);
  if(!center){
    const db=sql();
    const gate=await db`INSERT INTO pp_service_limits(key,next_at) VALUES ('geocode',now()+interval '1 second') ON CONFLICT(key) DO UPDATE SET next_at=now()+interval '1 second' WHERE pp_service_limits.next_at<=now() RETURNING key`;
    if(!gate.length)throw new HttpError(429,'The location finder is busy. Please try again in a few seconds.');
    const params=new URLSearchParams({q:location,format:'jsonv2',limit:'1',addressdetails:'1'});
    const response=await fetch('https://nominatim.openstreetmap.org/search?'+params,{headers:{'User-Agent':'PlantedAndPlated/1.0 ('+APP_URL+')','Accept-Language':'en'},signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new HttpError(502,'We couldn’t look up that location. Please try again.');
    const places=await response.json();
    if(!places.length)throw new HttpError(404,'Location not found. Try including your state or country.');
    center={lat:Number(places[0].lat),lon:Number(places[0].lon),name:places[0].display_name};
    if(!Number.isFinite(center.lat)||!Number.isFinite(center.lon))throw new HttpError(502,'That location could not be resolved.');
    await cache(geoKey,center,604800);
  }
  const researchKey=`farm-web:v2:${center.lat.toFixed(3)}:${center.lon.toFixed(3)}:${radius}`;
  const researchPromise=(async()=>{
    let research=await cached(researchKey);
    if(!research){
      research=await researchFarmDirectory(center,radius);
      await cache(researchKey,research,research.farms.length?21600:30);
    }
    return research;
  })();
  const searchKey=`farms:v4:${center.lat.toFixed(4)}:${center.lon.toFixed(4)}:${radius}`;
  let answer=await cached(searchKey);
  if(!answer){
    const around=`around:${Math.ceil(radius*1609.344)},${center.lat},${center.lon}`;
    const query=`[out:json][timeout:22];(nwr(${around})["shop"~"farm|greengrocer"];nwr(${around})["amenity"="marketplace"]["name"~"farm|grower|market",i];nwr(${around})["landuse"~"orchard|vineyard"];);out center tags;`;
    let result, source='OpenStreetMap contributors';
    try {
      result=await fetchFarmData(query);
    } catch (error) {
      console.warn('Overpass farm search unavailable; trying Photon fallback', { code: error.code || 'OVERPASS_UNAVAILABLE' });
      try {
        const features=await fetchPhotonFarmData(center);
        result={elements:photonFarmElements(features)};
        source='OpenStreetMap contributors (Photon fallback)';
      } catch { result={elements:[]}; source='Map providers unavailable'; }
    }
    answer={center,radius,farms:farmRows(result.elements||[],center,radius),checkedAt:new Date().toISOString(),source,note:'Map listings are community maintained and may be incomplete. Orchard and vineyard map areas are not confirmation of public access; check each farm before visiting.'};
    if(answer.farms.length)await cache(searchKey,answer,86400);
  }
  const research=await researchPromise;
  return {...answer,mapIncomplete:!answer.farms.length,researchIncomplete:!research.farms.length,researchedFarms:research.farms||[],researchSummary:research.summary||'',researchSources:research.sources||[],researchCheckedAt:research.checkedAt||null};
}
export function subscriptionBelongsTo(session,userId) {
  return session.mode==='subscription' && session.client_reference_id===userId &&
    session.metadata?.user_id===userId && !!session.subscription &&
    ['paid','no_payment_required'].includes(session.payment_status);
}
async function refreshPaidEntitlement(userId) {
  const db=sql();
  await db`UPDATE pp_profiles SET paid=is_demo
    OR EXISTS(SELECT 1 FROM pp_payments p WHERE p.user_id=pp_profiles.user_id
      AND NOT EXISTS(SELECT 1 FROM pp_refunds r WHERE r.payment_intent=p.payment_intent))
    OR EXISTS(SELECT 1 FROM pp_subscriptions s WHERE s.user_id=pp_profiles.user_id
      AND s.status IN ('active','trialing'))
    WHERE user_id=${userId}`;
}
async function syncSubscription(subscription,userId) {
  if(!subscription || subscription.metadata?.user_id!==userId)
    throw new HttpError(400,'This subscription does not belong to your account.','SUBSCRIPTION_NOT_OWNED');
  const db=sql();
  const periodEnd=subscription.current_period_end ? new Date(subscription.current_period_end*1000).toISOString() : null;
  await db`INSERT INTO pp_subscriptions(stripe_subscription_id,user_id,customer_id,status,current_period_end,cancel_at_period_end,updated_at)
    VALUES (${subscription.id},${userId},${typeof subscription.customer==='string'?subscription.customer:subscription.customer?.id||null},${subscription.status},${periodEnd},${subscription.cancel_at_period_end===true},now())
    ON CONFLICT(stripe_subscription_id) DO UPDATE SET customer_id=EXCLUDED.customer_id,status=EXCLUDED.status,current_period_end=EXCLUDED.current_period_end,
      cancel_at_period_end=EXCLUDED.cancel_at_period_end,updated_at=now()
    WHERE pp_subscriptions.user_id=EXCLUDED.user_id`;
  await refreshPaidEntitlement(userId);
}
async function syncCheckoutSession(session,userId) {
  if(!subscriptionBelongsTo(session,userId))
    throw new HttpError(400,'Your subscription checkout has not completed for this account.','CHECKOUT_NOT_COMPLETE');
  const subscriptionId=typeof session.subscription==='string'?session.subscription:session.subscription?.id;
  if(!subscriptionId)throw new HttpError(400,'Subscription confirmation is not ready. Please try again.');
  const subscription=await stripe().subscriptions.retrieve(subscriptionId);
  await syncSubscription(subscription,userId);
}
async function webhook(req) {
  if(!process.env.STRIPE_WEBHOOK_SECRET)throw new HttpError(503,'Payment updates are not connected yet.');
  if(!req.headers['stripe-signature'])throw new HttpError(400,'Missing payment signature.');
  let event;
  try {event=stripe().webhooks.constructEvent(await rawBody(req,1000000),req.headers['stripe-signature'],process.env.STRIPE_WEBHOOK_SECRET);}catch{throw new HttpError(400,'Invalid payment signature.');}
  await ensureSchema();const db=sql();
  if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)){
    const session=event.data.object;
    if(session.mode==='subscription' && session.metadata?.user_id){
      const owner=await db`SELECT user_id FROM pp_profiles WHERE user_id=${session.metadata.user_id}`;
      if(owner.length) await syncCheckoutSession(session,owner[0].user_id);
    }
  }
  if(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted'].includes(event.type)){
    const subscription=event.data.object,userId=subscription.metadata?.user_id;
    if(userId){
      const owner=await db`SELECT user_id FROM pp_profiles WHERE user_id=${userId}`;
      if(owner.length)await syncSubscription(subscription,owner[0].user_id);
    }
  }
  if(event.type==='charge.refunded'){
    const charge=event.data.object;
    if(charge.payment_intent && charge.amount_refunded>=charge.amount){
      const owners=await db`SELECT user_id FROM pp_payments WHERE payment_intent=${charge.payment_intent}`;
      await db`INSERT INTO pp_refunds(payment_intent) VALUES (${charge.payment_intent}) ON CONFLICT DO NOTHING`;
      for(const owner of owners)await refreshPaidEntitlement(owner.user_id);
    }
  }
  return {received:true};
}
export default async function handler(req,res) {
  res.setHeader('Cache-Control','no-store');res.setHeader('Content-Type','application/json; charset=utf-8');
  try {
    const url=new URL(req.url,APP_URL),action=url.searchParams.get('action')||'profile';
    const methods={health:['GET'],webhook:['POST'],profile:['GET'],pantry:['PUT'],generate:['POST'],'generate-desserts':['POST'],recipes:['GET','PATCH','DELETE'],farms:['POST'],checkout:['POST'],confirm:['POST'],portal:['POST']};
    if(!methods[action])throw new HttpError(404,'That kitchen feature could not be found.');
    if(!methods[action].includes(req.method)){res.setHeader('Allow',methods[action].join(', '));throw new HttpError(405,'That action is not supported.');}
    if(action==='health'){const billing=stripeConfiguration();res.statusCode=200;res.end(JSON.stringify({ai:!!process.env.OPENAI_API_KEY,payments:billing.payments,checkout:billing.checkout,webhook:billing.webhook,database:!!(process.env.DATABASE_URL||process.env.POSTGRES_URL)}));return;}
    if(action==='webhook'){res.statusCode=200;res.end(JSON.stringify(await webhook(req)));return;}
    if(!isAllowedOrigin(req.headers.origin))throw new HttpError(403,'This request is not allowed.');
    const user=await authenticate(req),profile=await ensureProfile(user),db=sql();
    let output;
    if(action==='profile')output=await profileData(profile);
    if(action==='pantry'){
      const data=await body(req),pantry=ingredientList(data.pantry),preferences=validPreferences(data.preferences);
      await db`UPDATE pp_profiles SET pantry=${JSON.stringify(pantry)}::jsonb,preferences=${JSON.stringify(preferences)}::jsonb WHERE user_id=${user.id}`;
      output={pantry,preferences};
    }
    if(action==='generate')output=await createRecipe(user,profile,await body(req));
    if(action==='generate-desserts')output=await createRecipe(user,profile,await body(req),true);
    if(action==='recipes'){
      if(req.method==='GET')output=await db`SELECT id,recipe,saved,created_at FROM pp_recipes WHERE user_id=${user.id} ORDER BY created_at DESC LIMIT 150`;
      else{
        const data=await body(req);if(!/^[0-9a-f-]{36}$/i.test(data.id||''))throw new HttpError(400,'Choose a recipe from your recipe box.');
        const rows=req.method==='DELETE'?await db`DELETE FROM pp_recipes WHERE id=${data.id} AND user_id=${user.id} RETURNING id`:await db`UPDATE pp_recipes SET saved=${data.saved===true} WHERE id=${data.id} AND user_id=${user.id} RETURNING id,saved`;
        if(!rows.length)throw new HttpError(404,'That recipe is not in your recipe box.');output=rows[0];
      }
    }
    if(action==='farms')output=await farmSearch(user,await body(req));
    if(action==='checkout'){
      if(profile.paid||profile.is_demo)throw new HttpError(409,'Your Kitchen Pass is already active.');
      const billing=stripeConfiguration();
      if(!billing.checkout)throw new HttpError(503,'Stripe checkout is not fully configured. Please try again later.','PAYMENTS_NOT_CONFIGURED');
      if(!billing.webhook)throw new HttpError(503,'Subscription updates are not configured yet. Please try again later.','BILLING_WEBHOOK_NOT_CONFIGURED');
      const price=await stripe().prices.retrieve(process.env.STRIPE_PRICE_ID);
      if(price.livemode !== (billing.mode==='live'))
        throw new HttpError(503,'The Stripe keys and monthly price must all use the same test or live mode.','STRIPE_MODE_MISMATCH');
      if(!price.active||price.currency!=='usd'||price.unit_amount!==1000||price.recurring?.interval!=='month'||price.recurring?.interval_count!==1)
        throw new HttpError(503,'The configured Stripe price must be an active $10 USD monthly recurring price.','INVALID_SUBSCRIPTION_PRICE');
      await reserve(user.id,'checkout:'+new Date().toISOString().slice(0,13),8);
      const session=await stripe().checkout.sessions.create({
        mode:'subscription',client_reference_id:user.id,customer_email:user.email,
        metadata:{user_id:user.id},subscription_data:{metadata:{user_id:user.id}},
        line_items:[{price:price.id,quantity:1}],
        success_url:appOriginForRequest(req)+'/kitchen.html?checkout=success&session_id={CHECKOUT_SESSION_ID}',
        cancel_url:appOriginForRequest(req)+'/kitchen.html?checkout=cancelled#pass'
      });
      if(!session.url)throw new HttpError(502,'Stripe did not return a hosted checkout URL. Please try again.');
      output={url:session.url};
    }
    if(action==='confirm'){
      const data=await body(req);if(!/^cs_[a-zA-Z0-9_]+$/.test(data.sessionId||''))throw new HttpError(400,'Invalid checkout reference.');
      const session=await stripe().checkout.sessions.retrieve(data.sessionId);
      await syncCheckoutSession(session,user.id);
      const rows=await db`SELECT * FROM pp_profiles WHERE user_id=${user.id}`;output=await profileData(rows[0]);
    }
    if(action==='portal'){
      const rows=await db`SELECT customer_id FROM pp_subscriptions WHERE user_id=${user.id} AND status IN ('active','trialing','past_due','unpaid') AND customer_id IS NOT NULL ORDER BY updated_at DESC LIMIT 1`;
      if(!rows.length)throw new HttpError(404,'No active subscription was found for this account.','SUBSCRIPTION_NOT_FOUND');
      const portal=await stripe().billingPortal.sessions.create({customer:rows[0].customer_id,return_url:APP_URL+'/kitchen.html#pass'});
      output={url:portal.url};
    }
    res.statusCode=200;res.end(JSON.stringify(output));
  }catch(error){
    const status=error.status||500;res.statusCode=status;
    if(status>=500)console.error('Kitchen request failed',{code:error.code||error.name,status});
    res.end(JSON.stringify({error:status<500||error.status?error.message:'The kitchen is temporarily unavailable. Please try again.',code:error.code||'SERVICE_ERROR'}));
  }
}
