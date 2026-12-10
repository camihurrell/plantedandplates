import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { ingredientList, validPreferences, milesBetween, farmRows, validateFarmDirectory, localDiscoveryLinks, validateRecipe, validateRecipeCollection, validateDessertCollection } from './domain.mjs';
import handler, { authenticate, subscriptionBelongsTo, quota, rawBody, photonFarmElements, isAllowedOrigin, stripeConfiguration, appOriginForRequest } from './server.mjs';
import vercelFunction from './api/app.js';

test('Stripe checkout returns customers to the same allowed Vercel preview origin',()=>{
  const preview='https://plantedandplates-git-fix-stripe-hoste-5ada5e-plated-and-planted.vercel.app';
  const env={APP_URL:'https://plantedandplates.vercel.app',VERCEL_URL:preview.slice('https://'.length)};
  assert.equal(appOriginForRequest({headers:{origin:preview}},env),preview);
  assert.equal(appOriginForRequest({headers:{}},env),preview);
  assert.equal(appOriginForRequest({headers:{origin:'https://attacker.example'}},env),preview);
});
test('API origin guard accepts production aliases but rejects unrelated hosts',()=>{
  assert.equal(isAllowedOrigin('https://plantedandplates.vercel.app'),true);
  assert.equal(isAllowedOrigin('https://plantedandplates-plated-and-planted.vercel.app'),true);
  assert.equal(isAllowedOrigin('https://plantedandplates-preview.example.vercel.app',{
    APP_URL:'https://plantedandplates.vercel.app',
    VERCEL_URL:'plantedandplates-preview.example.vercel.app'
  }),true);
  assert.equal(isAllowedOrigin('https://attacker.vercel.app',{
    APP_URL:'https://plantedandplates.vercel.app',
    VERCEL_URL:'plantedandplates-preview.example.vercel.app'
  }),false);
  assert.equal(isAllowedOrigin('null'),false);
  assert.equal(isAllowedOrigin(undefined),true);
});
test('pantry input normalizes duplicates and bounds inputs',()=>{
  assert.deepEqual(ingredientList(' Eggs, eggs, potatoes, , cheddar '),['eggs','potatoes','cheddar']);
  assert.equal(ingredientList(Array.from({length:100},(_,i)=>'item'+i)).length,50);
  assert.deepEqual(validPreferences({servings:999,minutes:123,diet:'invented',avoid:'tomato'}),{diet:'Any',avoid:'tomato',servings:8,minutes:30,includeSlow:false});
  assert.equal(validPreferences({minutes:30}).includeSlow,false);
  assert.equal(validPreferences({minutes:180}).minutes,180);
  assert.equal(validPreferences({minutes:180}).includeSlow,true);
  assert.equal(validPreferences({minutes:90}).includeSlow,false);
});
test('farm distances use the actual search origin and exclude out-of-radius places',()=>{
  assert.equal(milesBetween({lat:40,lon:-77},{lat:40,lon:-77}),0);
  const rows=farmRows([
    {type:'node',id:1,lat:40.01,lon:-77,tags:{name:'Near Farm',shop:'farm',website:'javascript:alert(1)'}},
    {type:'way',id:2,center:{lat:41,lon:-77},tags:{name:'Far Farm',shop:'farm'}},
    {type:'node',id:3,lat:40,lon:-77,tags:{}},
    {type:'way',id:4,center:{lat:40.01001,lon:-77},tags:{name:'Near Farm',shop:'farm'}}
  ],{lat:40,lon:-77},10);
  assert.equal(rows.length,1);assert.equal(rows[0].name,'Near Farm');assert.equal(rows[0].website,null);assert.ok(rows[0].miles<1);assert.match(rows[0].source,/openstreetmap.org\/node\/1$/);
});
test('farm map discovery includes farm shops, markets, orchards and produce shops without ingredient filters',()=>{
  const farms=farmRows([
    {type:'node',id:10,lat:40.01,lon:-77,tags:{name:'Family Farm Shop',shop:'farm'}},
    {type:'node',id:11,lat:40.02,lon:-77,tags:{name:'Town Farmers Market',amenity:'marketplace'}},
    {type:'way',id:12,center:{lat:40.03,lon:-77},tags:{name:'Apple Orchard',landuse:'orchard'}},
    {type:'node',id:13,lat:40.04,lon:-77,tags:{name:'Valley Produce',shop:'greengrocer'}}
  ],{lat:40,lon:-77},10);
  assert.deepEqual(farms.map(farm=>farm.type),[
    'Farm shop / farm stand','Farmers market / local market','Orchard / u-pick','Produce market'
  ]);
  assert.equal(farms.length,4);
});
test('farm website research sanitizes links and drops unsupported listings',()=>{
  const directory=validateFarmDirectory({
    summary:'A broad local food directory.',
    farms:[
      {name:'Good Farm',type:'Family farm',town:'Nearby',address:'1 Farm Lane',website:'https://goodfarm.example',description:'A family farm.',offerings:['vegetables','eggs'],seasonalNotes:'U-pick berries in summer.',sourceUrls:['https://goodfarm.example/about','javascript:alert(1)']},
      {name:'Unverified Listing',type:'Farm',town:'Nearby',address:'',website:'javascript:alert(1)',description:'No source.',offerings:[],seasonalNotes:'',sourceUrls:[]}
    ]
  });
  assert.equal(directory.farms.length,1);
  assert.equal(directory.farms[0].website,'https://goodfarm.example/');
  assert.deepEqual(directory.farms[0].sourceUrls,['https://goodfarm.example/about']);
  assert.deepEqual(directory.farms[0].offerings,['vegetables','eggs']);
});
test('Photon fallback keeps named OSM farm shops and relevant markets only',()=>{
  const elements=photonFarmElements([
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.85,40.79]},properties:{name:'Happy Valley Farm',osm_key:'shop',osm_value:'farm',osm_type:'N',osm_id:42,street:'Farm Lane',city:'State College',produce:'apples',products:'eggs'}},
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.86,40.80]},properties:{name:'State College Farmers Market',osm_key:'amenity',osm_value:'marketplace',osm_type:'W',osm_id:43}},
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.86,40.805]},properties:{name:'Valley Orchard',osm_key:'landuse',osm_value:'orchard',osm_type:'W',osm_id:47}},
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.86,40.806]},properties:{name:'Fresh Produce Shop',osm_key:'shop',osm_value:'greengrocer',osm_type:'N',osm_id:48}},
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.87,40.81]},properties:{name:'Coffee Shop',osm_key:'amenity',osm_value:'cafe',osm_type:'N',osm_id:44}},
    {type:'Feature',geometry:{type:'Point',coordinates:[-77.87,40.81]},properties:{osm_key:'shop',osm_value:'farm',osm_type:'N',osm_id:45}},
    {type:'Feature',geometry:{type:'Point',coordinates:[]},properties:{name:'Broken location',osm_key:'shop',osm_value:'farm',osm_type:'N',osm_id:46}}
  ]);
  assert.equal(elements.length,4);
  assert.equal(elements[0].type,'node');
  assert.equal(elements[0].tags.shop,'farm');
  assert.equal(elements[0].tags['addr:city'],'State College');
  assert.equal(elements[0].tags.produce,'apples');
  assert.equal(elements[0].tags.products,'eggs');
  assert.equal(elements[1].type,'way');
  assert.equal(elements[1].tags.amenity,'marketplace');
  assert.equal(elements[2].tags.landuse,'orchard');
  assert.equal(elements[3].tags.shop,'greengrocer');
});

test('Stripe billing readiness requires matching API key modes, a price, and a webhook secret',()=>{
  const base={STRIPE_SECRET_KEY:'sk_test_example',STRIPE_PRICE_ID:'price_test_example'};
  assert.deepEqual(stripeConfiguration(base),{checkout:true,webhook:false,payments:false,mode:'test'});
  assert.deepEqual(stripeConfiguration({...base,STRIPE_WEBHOOK_SECRET:'whsec_test_example'}),{checkout:true,webhook:true,payments:true,mode:'test'});
  assert.deepEqual(stripeConfiguration({...base,STRIPE_PRICE_ID:'',STRIPE_WEBHOOK_SECRET:'whsec_test_example'}),{checkout:false,webhook:true,payments:false,mode:null});
  assert.deepEqual(stripeConfiguration({...base,STRIPE_SECRET_KEY:'sk_live_example',STRIPE_WEBHOOK_SECRET:'whsec_live_example'}),{checkout:true,webhook:true,payments:true,mode:'live'});
  assert.deepEqual(stripeConfiguration({}),{checkout:false,webhook:false,payments:false,mode:null});
});

test('subscription checkout completion is bound to the signed-in owner and a paid subscription session',()=>{
  const valid={mode:'subscription',client_reference_id:'user-a',metadata:{user_id:'user-a'},subscription:'sub_123',payment_status:'paid'};
  assert.equal(subscriptionBelongsTo(valid,'user-a'),true);
  assert.equal(subscriptionBelongsTo(valid,'user-b'),false);
  for(const change of [{payment_status:'unpaid'},{metadata:{user_id:'user-b'}},{mode:'payment'},{subscription:null},{client_reference_id:'user-b'}])
    assert.equal(subscriptionBelongsTo({...valid,...change},'user-a'),false);
  assert.equal(subscriptionBelongsTo({...valid,payment_status:'no_payment_required'},'user-a'),true);
});
test('demo email alone never grants a paid allowance',()=>{
  assert.equal(quota({email:'customer@example.com',paid:false,is_demo:false}).limit,0);
  assert.equal(quota({paid:true},new Date('2026-11-18T01:00:00Z')).bucket,'recipes:day:2026-11-18');
  assert.equal(quota({is_demo:true}).limit,30);
});
test('incomplete and malformed AI outputs are rejected instead of saved',()=>{
  assert.throws(()=>validateRecipe({title:'Dinner'}));
  const recipe={title:'Lemony beans',description:'Warm beans and greens.',servings:2,minutes:20,ingredients:[{name:'beans',quantity:'1 can',fromPantry:true},{name:'lemon',quantity:'1/2',fromPantry:false}],steps:['Warm the beans.','Add lemon and serve.'],flavorTip:'Brown the beans first.',seasonalTip:'Use local greens when available.',shoppingList:['1 lemon']};
  assert.equal(validateRecipe(recipe),recipe);
  assert.throws(()=>validateRecipe({...recipe,servings:100}));
  assert.throws(()=>validateRecipe({...recipe,steps:['One step']}));
});

test('standalone dessert collections contain only dessert recipes',()=>{
  const base={title:'Chocolate berries',description:'A simple sweet finish.',servings:2,minutes:25,ingredients:[{name:'chocolate',quantity:'100 g',fromPantry:true},{name:'strawberries',quantity:'1 cup',fromPantry:true}],steps:['Melt the chocolate gently.','Dip the berries and chill.'],flavorTip:'Add a pinch of salt.',seasonalTip:'Use ripe fruit when available.',shoppingList:[],collection:'dessert'};
  const recipes=[base,{...base,title:'Apple crumble',minutes:50},{...base,title:'Vanilla pudding',minutes:20}];
  assert.equal(validateDessertCollection({recipes}).length,3);
  assert.throws(()=>validateDessertCollection({recipes:recipes.slice(0,2)}));
  assert.throws(()=>validateDessertCollection({recipes:[...recipes.slice(0,2),{...base,collection:'pantry'}]}));
});
test('recipe collections support flexible counts, longer meals, and desserts',()=>{
  const base={title:'A good dinner',description:'A practical, flavorful dish.',servings:2,minutes:35,ingredients:[{name:'beans',quantity:'1 can',fromPantry:true},{name:'onion',quantity:'1',fromPantry:true}],steps:['Cook the onion.','Add beans and finish.'],flavorTip:'Brown the onion well.',seasonalTip:'Use local greens when available.',shoppingList:[]};
  const recipes=[
    {...base,collection:'pantry'},
    {...base,title:'Pantry supper two',collection:'pantry'},
    {...base,title:'Shop dish',collection:'shopping',shoppingList:['1 lemon','fresh parsley','olive oil']},
    {...base,title:'Another shop dish',collection:'shopping',shoppingList:['1 bell pepper','1 can tomatoes','fresh basil']},
    {...base,title:'Sunday braise',collection:'slow',minutes:150},
    {...base,title:'Apple crumble',collection:'dessert',minutes:55}
  ];
  assert.equal(validateRecipeCollection({recipes}).length,6);
  assert.throws(()=>validateRecipeCollection({recipes:recipes.filter(r=>r.title!=='Another shop dish')}));
  assert.throws(()=>validateRecipeCollection({recipes:recipes.map((r,i)=>i===4?{...r,minutes:90}:r)}));
  assert.throws(()=>validateRecipeCollection({recipes:recipes.map((r,i)=>i===0?{...r,shoppingList:['one','two','three']}:r)}));
  assert.throws(()=>validateRecipeCollection({recipes:recipes.filter(r=>r.collection!=='dessert')}));
  assert.equal(validateRecipeCollection({recipes:recipes.filter(r=>r.collection!=='dessert')},{includeDesserts:false}).length,5);
  assert.equal(validateRecipeCollection({recipes:recipes.filter(r=>r.collection!=='slow')},{includeSlow:false}).length,5);
});
test('raw Stripe webhook bytes retain exact whitespace and body limits apply',async()=>{
  const bytes=Buffer.from('{ "id": "evt_test" }\n');
  assert.deepEqual(await rawBody(Readable.from([bytes])),bytes);
  await assert.rejects(()=>rawBody(Readable.from([Buffer.alloc(100)]),20),e=>e.status===413);
});
test('server rejects unsigned accounts and unsupported methods before touching database',async()=>{
  for(const [method,url,status] of [['GET','/api/app?action=profile',401],['POST','/api/app?action=profile',405],['GET','/api/app?action=missing',404]]){
    const req=Readable.from([]);req.method=method;req.url=url;req.headers={};
    const res={headers:{},setHeader(k,v){this.headers[k]=v},end(value){this.body=JSON.parse(value)}};
    await handler(req,res);assert.equal(res.statusCode,status);assert.ok(res.body.error);
  }
});
test('Vercel web-standard adapter serves JSON and rejects forged webhook signatures',async()=>{
  const health=await vercelFunction.fetch(new Request('http://localhost/api/app?action=health'));
  assert.equal(health.status,200);assert.equal(typeof (await health.json()).ai,'boolean');
  process.env.STRIPE_SECRET_KEY='sk_test_example';process.env.STRIPE_WEBHOOK_SECRET='whsec_example';
  try{
    const result=await vercelFunction.fetch(new Request('http://localhost/api/app?action=webhook',{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':'t=1,v1=forged'},body:'{ "id": "evt_fake" }\n'}));
    assert.equal(result.status,400);assert.match((await result.json()).error,/signature/);
  }finally{delete process.env.STRIPE_SECRET_KEY;delete process.env.STRIPE_WEBHOOK_SECRET;}
});
test('signed Neon tokens require trusted key, issuer, audience and an actual user',async()=>{
  const keys=await generateKeyPair('EdDSA'),jwk=await exportJWK(keys.publicKey);jwk.kid='trusted';
  const jwks=http.createServer((req,res)=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify({keys:[jwk]}));});
  await new Promise(resolve=>jwks.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+jwks.address().port;
  process.env.NEON_AUTH_BASE_URL=origin+'/auth';
  process.env.NEON_AUTH_JWKS_URL=origin+'/.well-known/jwks.json';
  const token=async(payload={},issuer=origin,audience=origin,key=keys.privateKey)=>{
    const jwt=new SignJWT({email:'cook@example.com',name:'Cook',role:'authenticated',...payload}).setProtectedHeader({alg:'EdDSA',kid:'trusted'}).setSubject('user-a').setIssuer(issuer).setExpirationTime('5m');
    if(audience!==null)jwt.setAudience(audience);
    return jwt.sign(key);
  };
  try{
    const user=await authenticate({headers:{authorization:'Bearer '+await token()}});assert.equal(user.id,'user-a');
    // Neon Managed Auth tokens can omit aud; issuer + trusted EdDSA signature are authoritative.
    const noAudience=await token({},origin,null);
    assert.equal((await authenticate({headers:{authorization:'Bearer '+noAudience}})).id,'user-a');
    for(const invalid of [await token({},'https://attacker.test'),await token({},origin,'wrong-audience'),await token({role:'anonymous'}),await token({banned:true}),await token({email:null})])await assert.rejects(()=>authenticate({headers:{authorization:'Bearer '+invalid}}),e=>e.status===401);
    const attacker=await generateKeyPair('EdDSA');
    await assert.rejects(()=>token({},origin,origin,attacker.privateKey).then(value=>authenticate({headers:{authorization:'Bearer '+value}})),e=>e.status===401);
  }finally{jwks.close();delete process.env.NEON_AUTH_BASE_URL;delete process.env.NEON_AUTH_JWKS_URL;}
});

test('local discovery builds location-specific searches and trusted directories without remote API calls',()=>{
  const result=localDiscoveryLinks('State College, PA',25);
  assert.equal(result.searches.length,7);
  assert.ok(result.searches.every(item=>item.url.startsWith('https://www.google.com/')));
  assert.ok(decodeURIComponent(new URL(result.searches[0].url).searchParams.get('query')).includes('farms and farm stands near State College, PA within 25 miles'));
  assert.ok(result.directories.some(item=>item.title==='Penn State PA Farm Market Finder'));
  assert.ok(result.directories.some(item=>item.title==='USDA Local Food Directories'));
  const national=localDiscoveryLinks('Burlington, VT',50);
  assert.equal(national.radius,50);
  assert.ok(!national.directories.some(item=>item.title==='Penn State PA Farm Market Finder'));
  assert.deepEqual(localDiscoveryLinks('',25).searches,[]);
});
