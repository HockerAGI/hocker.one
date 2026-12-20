export const AGI_RESEARCH_GATE_VERSION = "agi-research-gate-v1.0.0";

export type AgiResearchSource = {
  id: string;
  title: string;
  authority: string;
  url: string;
  appliesTo: string[];
  gateRule: string;
};

export type AgiResearchRule = {
  id: string;
  label: string;
  appliesTo: string[];
  guardianAgis: string[];
  requiredEvidence: string[];
  blockedUntilSatisfied: boolean;
};

export const AGI_RESEARCH_GATE_SOURCES: AgiResearchSource[] = [
  {
    id: "next-route-handlers",
    title: "Next.js Route Handlers",
    authority: "Next.js",
    url: "https://nextjs.org/docs/app/getting-started/route-handlers",
    appliesTo: ["hostia", "vertx", "nova"],
    gateRule: "Endpoints nuevos deben usar Route Handlers server-side y validar método, entrada, salida y modo dinámico cuando dependen de datos vivos.",
  },
  {
    id: "supabase-rls",
    title: "Supabase Row Level Security",
    authority: "Supabase",
    url: "https://supabase.com/docs/guides/database/postgres/row-level-security",
    appliesTo: ["vertx", "hostia", "jurix", "nova"],
    gateRule: "Toda tabla expuesta debe tener RLS evaluado; service_role solo en backend seguro.",
  },
  {
    id: "supabase-api-keys",
    title: "Supabase API Keys",
    authority: "Supabase",
    url: "https://supabase.com/docs/guides/api/api-keys",
    appliesTo: ["vertx", "hostia", "numia"],
    gateRule: "service_role y secret keys nunca deben llegar al cliente, navegador, URL, logs públicos ni bundle.",
  },
  {
    id: "vercel-env",
    title: "Vercel Environment Variables",
    authority: "Vercel",
    url: "https://vercel.com/docs/environment-variables",
    appliesTo: ["hostia", "vertx"],
    gateRule: "Todo cambio de variables requiere nuevo deployment para aplicar en producción.",
  },
  {
    id: "owasp-api-top10-2023",
    title: "OWASP API Security Top 10 2023",
    authority: "OWASP",
    url: "https://owasp.org/API-Security/editions/2023/en/0x11-t10/",
    appliesTo: ["vertx", "jurix", "numia", "hostia", "nova"],
    gateRule: "Flujos sensibles deben controlar autorización por objeto, función, propiedad, autenticación y abuso de flujos de negocio.",
  },
  {
    id: "nist-sp-800-63-4",
    title: "NIST SP 800-63-4 Digital Identity Guidelines",
    authority: "NIST",
    url: "https://www.nist.gov/publications/nist-sp-800-63-4-digital-identity-guidelines",
    appliesTo: ["jurix", "vertx", "chido_gerente"],
    gateRule: "KYC, identidad y autenticación deben tratarse como procesos de assurance, proofing, privacidad y riesgo.",
  },
  {
    id: "segob-juegos-sorteos",
    title: "Dirección General de Juegos y Sorteos",
    authority: "SEGOB",
    url: "https://juegosysorteos.segob.gob.mx/es/Juegos_y_Sorteos/Prohibiciones",
    appliesTo: ["jurix", "chido_gerente", "nova"],
    gateRule: "Operación de juegos con apuesta o sorteos exige revisión legal y permiso aplicable antes de ejecución real.",
  },
  {
    id: "sat-actividades-vulnerables",
    title: "SAT Actividades Vulnerables",
    authority: "SAT",
    url: "https://www.sat.gob.mx/minisitio/ActividadesVulnerables/index.html",
    appliesTo: ["jurix", "numia", "chido_gerente", "nova"],
    gateRule: "Juegos con apuesta, concursos o sorteos pueden implicar obligaciones PLD/AML, alta, identificación, avisos e informes.",
  },
];

export const AGI_RESEARCH_GATE_RULES: AgiResearchRule[] = [
  {
    id: "official_sources_required",
    label: "Fuentes oficiales obligatorias",
    appliesTo: ["all"],
    guardianAgis: ["syntia", "jurix", "vertx"],
    requiredEvidence: ["official_url", "date_checked", "source_summary", "decision"],
    blockedUntilSatisfied: true,
  },
  {
    id: "sensitive_actions_dry_run_only",
    label: "Acciones sensibles solo dry-run hasta aprobación",
    appliesTo: ["approve_kyc", "confirm_deposit", "reject_deposit", "pay_withdrawal", "modify_balance"],
    guardianAgis: ["jurix", "vertx", "numia", "chido_gerente"],
    requiredEvidence: ["research_gate", "audit_log", "explicit_approval", "hmac_signature"],
    blockedUntilSatisfied: true,
  },
  {
    id: "no_bet_execution",
    label: "Apuestas reales bloqueadas",
    appliesTo: ["execute_bet"],
    guardianAgis: ["jurix", "vertx", "chido_wins", "nova"],
    requiredEvidence: ["legal_authorization", "risk_review", "business_approval"],
    blockedUntilSatisfied: true,
  },
  {
    id: "server_side_secrets_only",
    label: "Secretos solo server-side",
    appliesTo: ["supabase_service_role", "hmac_secret", "payment_keys"],
    guardianAgis: ["vertx", "hostia"],
    requiredEvidence: ["server_only_usage", "no_client_exposure", "deployment_validation"],
    blockedUntilSatisfied: true,
  },
];

export const CHIDO_RESEARCH_GATE_MATRIX = [
  {
    area: "KYC",
    actions: ["approve_kyc"],
    guardianAgis: ["jurix", "vertx", "chido_gerente"],
    requiredSources: ["nist-sp-800-63-4", "owasp-api-top10-2023"],
    status: "dry_run_only",
  },
  {
    area: "Dinero",
    actions: ["confirm_deposit", "reject_deposit", "pay_withdrawal", "modify_balance"],
    guardianAgis: ["numia", "vertx", "jurix", "chido_gerente"],
    requiredSources: ["sat-actividades-vulnerables", "owasp-api-top10-2023", "supabase-rls"],
    status: "dry_run_only",
  },
  {
    area: "Apuestas",
    actions: ["execute_bet"],
    guardianAgis: ["jurix", "vertx", "chido_wins", "nova"],
    requiredSources: ["segob-juegos-sorteos", "sat-actividades-vulnerables"],
    status: "blocked",
  },
  {
    area: "Infraestructura",
    actions: ["deploy", "env_change", "endpoint_change"],
    guardianAgis: ["hostia", "vertx"],
    requiredSources: ["next-route-handlers", "vercel-env", "supabase-api-keys"],
    status: "controlled",
  },
] as const;

// Specialist research maintenance is not an execution authorization or a new memory store.
// Primary source discovery does not certify that a model has learned its contents.
export const AGI_SPECIALIST_REVIEW_VERSION = "specialist-research-v1";
export const AGI_SPECIALIST_SOURCE_DISCOVERY_DATE = "2026-12-19";
const specialistSource = (id:string,title:string,authority:string,url:string) => ({id,title,authority,url});
export const AGI_SPECIALIST_SOURCES = [
  specialistSource("sre-monitoring","Monitoring systems","Google SRE","https://sre.google/workbook/monitoring/"),
  specialistSource("vercel-observability","Observability","Vercel","https://vercel.com/docs/observability"),
  specialistSource("cloudflare-observability","Workers Logs","Cloudflare","https://developers.cloudflare.com/workers/observability/logs/workers-logs/"),
  specialistSource("github-actions-runs","Workflow run metadata","GitHub","https://docs.github.com/en/rest/actions/workflow-runs"),
  specialistSource("node-tls","TLS","Node.js","https://nodejs.org/api/tls.html"),
  specialistSource("node-dns","DNS","Node.js","https://nodejs.org/api/dns.html"),
  specialistSource("nist-ai-rmf-genai","AI RMF Generative AI Profile (NIST AI 600-1)","NIST","https://doi.org/10.6028/NIST.AI.600-1"),
  specialistSource("nist-privacy-framework","Privacy Framework 1.1","NIST","https://www.nist.gov/privacy-framework"),
  specialistSource("owasp-asvs","Application Security Verification Standard","OWASP","https://asvs.owasp.org/"),
  specialistSource("wcag-22","Accessibility Guidelines 2.2","W3C","https://www.w3.org/TR/WCAG22/"),
  specialistSource("c2pa-specifications","Content provenance and authenticity","C2PA","https://spec.c2pa.org/"),
  specialistSource("google-ads-policy","Advertising policies","Google Ads","https://support.google.com/adspolicy/answer/6008942?hl=en-GB"),
  specialistSource("hubspot-crm-search","CRM Search API","HubSpot","https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm"),
  specialistSource("nist-statistics","Engineering Statistics Handbook","NIST","https://www.itl.nist.gov/div898/handbook/howto.htm"),
  specialistSource("sat-cfdi","Electronic invoicing","SAT","https://wwwmat.sat.gob.mx/tramites/82914/genera-facturas-por-tu-actividad-como-persona-fisica"),
  specialistSource("who-gambling-harms","Gambling harm prevention","WHO","https://www.who.int/news-room/fact-sheets/detail/gambling/"),
] as const;

type SpecialistPlan = {focus:string;maximum_age_days:number;sources:readonly string[]};
// Age limits are internal review targets, not external publication promises.
// Regulated, platform-policy and infrastructure domains receive shorter review windows.
export const AGI_SPECIALIST_REVIEW_PLAN:Readonly<Record<string,SpecialistPlan>> = {
  nova:{focus:"orquestación, calidad y riesgo de IA",maximum_age_days:14,sources:["nist-ai-rmf-genai","sre-monitoring","owasp-asvs"]},
  syntia:{focus:"memoria, procedencia, consentimiento, privacidad y resistencia a datos engañosos",maximum_age_days:14,sources:["nist-ai-rmf-genai","nist-privacy-framework","supabase-rls"]},
  vertx:{focus:"seguridad verificable, permisos y respuesta a incidentes",maximum_age_days:7,sources:["owasp-asvs","owasp-api-top10-2023","supabase-rls","nist-sp-800-63-4"]},
  jurix:{focus:"revisión normativa y privacidad, sin sustituir asesoría jurídica",maximum_age_days:7,sources:["nist-privacy-framework","nist-sp-800-63-4","segob-juegos-sorteos","sat-actividades-vulnerables"]},
  curvewind:{focus:"validación de escenarios, incertidumbre y límites de predicción",maximum_age_days:14,sources:["nist-statistics","nist-ai-rmf-genai","who-gambling-harms"]},
  numia:{focus:"control financiero, conciliación, fiscalidad y comunicación de incertidumbre",maximum_age_days:7,sources:["sat-cfdi","sat-actividades-vulnerables","nist-statistics","owasp-asvs"]},
  candy:{focus:"comunicación visual, accesibilidad y procedencia de contenido",maximum_age_days:30,sources:["wcag-22","c2pa-specifications","nist-ai-rmf-genai"]},
  pro_ia:{focus:"producción audiovisual, accesibilidad y autenticidad",maximum_age_days:30,sources:["c2pa-specifications","wcag-22","nist-ai-rmf-genai"]},
  nova_ads:{focus:"políticas publicitarias, calidad de activos y medición responsable",maximum_age_days:7,sources:["google-ads-policy","wcag-22","c2pa-specifications"]},
  hostia:{focus:"disponibilidad, seguridad de despliegues, DNS/TLS, telemetría, incidentes y recuperación",maximum_age_days:7,sources:["sre-monitoring","vercel-observability","cloudflare-observability","github-actions-runs","node-tls","node-dns","next-route-handlers","supabase-api-keys","owasp-asvs"]},
  trackhok:{focus:"telemetría consentida, precisión y minimización de datos",maximum_age_days:14,sources:["nist-privacy-framework","nist-statistics","owasp-asvs"]},
  nexpa:{focus:"bienestar digital, protección ética, privacidad y autorización explícita",maximum_age_days:7,sources:["nist-privacy-framework","owasp-asvs","wcag-22"]},
  shadows:{focus:"investigación defensiva autorizada y prevención de abuso",maximum_age_days:7,sources:["nist-privacy-framework","owasp-asvs","nist-ai-rmf-genai"]},
  chido_wins:{focus:"prevención de daño, incertidumbre estadística y ningún juego real autorizado por esta política",maximum_age_days:7,sources:["who-gambling-harms","nist-statistics","segob-juegos-sorteos"]},
  chido_gerente:{focus:"cumplimiento supervisado, prevención de daño y controles financieros",maximum_age_days:7,sources:["who-gambling-harms","segob-juegos-sorteos","sat-actividades-vulnerables","nist-sp-800-63-4"]},
  revia:{focus:"operación comercial consentida, calidad CRM y medición responsable",maximum_age_days:14,sources:["hubspot-crm-search","nist-privacy-framework","nist-statistics"]},
};
export type SpecialistReviewEvidence = {source_id:string;source_url:string;reviewed_at:string;revision:string;source_summary:string;risk_note:string;review_reference:string;decision:"approved"|"pending"|"rejected"};
/** Caller must retrieve verified evidence from existing SYNTIA review path. This function only evaluates completeness and freshness; it never publishes memory, changes grants, or certifies expertise. */
export function assessSpecialistResearch(agiId:string,evidence:readonly SpecialistReviewEvidence[],now=Date.now()){
 const plan=Object.prototype.hasOwnProperty.call(AGI_SPECIALIST_REVIEW_PLAN,agiId)?AGI_SPECIALIST_REVIEW_PLAN[agiId]:undefined;
 if(!plan||!Number.isFinite(now))throw Error("SPECIALIST_REVIEW_SCOPE_INVALID");
 const byId=new Map([...AGI_RESEARCH_GATE_SOURCES,...AGI_SPECIALIST_SOURCES].map(source=>[source.id,source.url]));
 const sources=plan.sources.map(source_id=>{
   const url=byId.get(source_id);
   if(!url)throw Error("SPECIALIST_REVIEW_SOURCE_INVALID");
   const matching=evidence.filter(row=>row.source_id===source_id&&row.source_url===url&&
     Number.isFinite(Date.parse(row.reviewed_at))&&Date.parse(row.reviewed_at)<=now);
   const checked=matching.reduce((max,row)=>Math.max(max,Date.parse(row.reviewed_at)),-Infinity);
   const latest=matching.filter(row=>Date.parse(row.reviewed_at)===checked);
   // A later pending/rejected or incomplete decision must not be hidden by an older approval.
   const approved=latest.length>0&&latest.every(row=>row.decision==="approved"&&
     [row.revision,row.source_summary,row.risk_note,row.review_reference].every(value=>typeof value==="string"&&value.trim().length>0));
   return {source_id,url,state:!approved?"missing":now-checked>plan.maximum_age_days*86400000?"stale":"current",reviewed_at:Number.isFinite(checked)?new Date(checked).toISOString():null};
 });
 return {agi_id:agiId,version:AGI_SPECIALIST_REVIEW_VERSION,focus:plan.focus,maximum_age_days:plan.maximum_age_days,sources,review_complete:sources.every(x=>x.state==="current"),certifies_expertise:false,authorizes_actions:false};
}
