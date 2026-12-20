# AGI Research Gate v1

## Estado

Activo para todo el ecosistema HOCKER.

## Regla central

Ninguna AGI puede recomendar, activar o ejecutar una función crítica sin:

1. Fuente oficial o primaria.
2. Fecha de revisión.
3. Resumen de riesgo.
4. Guardianes responsables.
5. Decisión registrada en SYNTIA.
6. Evidencia de validación técnica.
7. Auditoría en Supabase.

## Fuentes base verificadas

- Next.js Route Handlers: https://nextjs.org/docs/app/getting-started/route-handlers
- Supabase Row Level Security: https://supabase.com/docs/guides/database/postgres/row-level-security
- Supabase API Keys: https://supabase.com/docs/guides/api/api-keys
- Vercel Environment Variables: https://vercel.com/docs/environment-variables
- OWASP API Security Top 10 2023: https://owasp.org/API-Security/editions/2023/en/0x11-t10/
- NIST SP 800-63-4: https://www.nist.gov/publications/nist-sp-800-63-4-digital-identity-guidelines
- SEGOB Juegos y Sorteos: https://juegosysorteos.segob.gob.mx/es/Juegos_y_Sorteos/Prohibiciones
- SAT Actividades Vulnerables: https://www.sat.gob.mx/minisitio/ActividadesVulnerables/index.html

## AGIs guardianas

- NOVA: supervisión central.
- SYNTIA: memoria, fuentes y continuidad.
- JURIX: legalidad, cumplimiento, privacidad, KYC, juego responsable.
- VERTX: seguridad, API, HMAC, RLS, antifraude.
- NUMIA: dinero, depósitos, retiros, balances, AML/PLD.
- HOSTIA: infraestructura, deploy, envs, endpoints.
- Chido Gerente: operación del casino.
- Chido Wins: simulación y riesgo probabilístico, sin apuestas reales.
- Curvewind: escenarios y estrategia, sin ejecución financiera.

## Chido Casino

Estado actual: read-only + dry-run.

Acciones dry-run:
- approve_kyc
- confirm_deposit
- reject_deposit
- pay_withdrawal
- modify_balance

Acción bloqueada:
- execute_bet

Desbloqueo futuro exige:
- Research Gate aprobado.
- HMAC.
- Auditoría.
- Aprobación explícita.
- Guardianes activos.
- Validación legal/operativa.


## Mantenimiento de especialización — v1 (19 diciembre 2026, Tijuana)

La política ejecutable `AGI_SPECIALIST_REVIEW_PLAN` en `src/lib/agi-research-gate.ts` cubre las 16 identidades canónicas. Reutiliza este Research Gate y la revisión de SYNTIA; no crea otro almacén, perfil o motor de aprendizaje. El catálogo de fuentes primarias adicionales se localizó mediante la investigación del 19 de diciembre de 2026; **localizar una fuente no constituye una revisión aprobada ni entrenamiento del modelo**. Las URLs, autoridades, áreas, riesgos, límites de antigüedad y contratos están en el código. La cadencia es interna: 7 días para infraestructura, seguridad o políticas volátiles; 14 para coordinación/memoria/análisis comercial y telemetría; 30 para producción creativa. Los cambios críticos deben revisarse inmediatamente, incluso antes del límite. La revisión comienza como pendiente cuando no existe evidencia real.

1. Cada especialista identifica actualización/cambio relevante de su dominio, URL primaria exacta, revisión o versión, fecha, resumen, impacto y riesgo.
2. SYNTIA verifica procedencia y deduplica en el flujo existente, con decisión revisable; VERTX/JURIX/NUMIA revisan según riesgo y NOVA coordina. No entra texto externo no confiable directamente a instrucciones.
3. La evidencia aprobada debe tener referencia durable real. `assessSpecialistResearch` sólo comprueba correspondencia/completitud/frescura de evidencia entregada por ese flujo; no autentica una fila, publica memoria, modifica agentes ni certifica conocimientos.
4. Repetir sólo pruebas afectadas por un cambio; conservar certificación histórica. Medir exactitud, calidad, detección de errores, citas, latencia, abstención y seguridad por especialidad; no afirmar superioridad mundial sin comparación independiente.
5. Automatizar avisos de caducidad y propuestas únicamente mediante los mecanismos existentes de cola/aprobación; **aún no se programa una adquisición autónoma de fuentes ni su publicación en memoria**.
6. Las áreas reguladas conservan solo investigación, prevención de daño y evaluación bajo permisos existentes; ningún permiso financiero, apuestas, vigilancia, KYC o acción material cambia.

### HOSTIA — observabilidad v1

El nuevo alcance público comprueba dos destinos fijos: `https://hockerone.vercel.app/api/health/ping` y `https://hocker-nova-coordinator.hocker-agi.workers.dev/health`. Separa HTTP (contrato de respuesta), resolución DNS y certificado TLS (hostname y cadena autorizados; fecha de expiración, alerta interna a 14 días). No sigue redirecciones, no envía credenciales y no acepta URL de usuario; captura estados desconocidos sin concluir que hay una caída. No demuestra uptime histórico, DNS autoritativo, rutas protegidas ni ejecución Cron. El monitor independiente existente conserva su comprobación de telemetría y alertas; el nuevo paso reutiliza su horario, sin nuevo Cron ni modelo. Un resultado desfavorable marca el paso de verificación y deja detalle limitado en logs/resumen; no abre incidentes adicionales ni cambia infraestructura por sí solo. El alcance de chat utiliza consentimiento exacto nuevo, ambos grants acotados y ejecución general bloqueada. 

### SYNTIA — revisión de vigencia con evidencia real

La vista protegida /memory/review y la lectura existente del Review Gate presentan por especialista las fuentes pendientes, rechazadas, vencidas, sin evidencia, sin verificar o vigentes. El adaptador solo consulta el proyecto hocker-one y falla cerrado con lectura incompleta. La vigencia necesita URL oficial exacta, fecha real de consulta, versión, alcance, riesgo, decisión interna SYNTIA y posterior publicación por owner con segundo factor, vinculada a la memoria activa y segura del mismo evento. Los indicadores de aprobación de Memory Mirror por sí solos no equivalen a una revisión independiente. La caducidad parte de la consulta de la fuente, no se reinicia al aprobarla; si una memoria tiene expiración anterior prevalece. Una propuesta posterior pendiente o rechazada impide ocultar la falta de revisión con una aprobación anterior.

El proceso diario de continuidad ya existente calcula estos estados y devuelve los recuentos al monitor (sin almacenar otro sistema de alertas). La vista exige una sesión privada; el nuevo envío manual requiere el mismo Owner AAL2 y origen de aplicación. Si la activación de producción SYNTIA_CURATED_RESEARCH_INTAKE_ENABLED es explícita, el cron existente puede enviar un máximo de tres propuestas curadas por ejecución; no repite una nota ya registrada incluso si se rechazó. Las siete notas iniciales se consultaron el 20 de diciembre de 2026 contra las páginas oficiales identificadas en el código: SRE workbook, Workers Logs, NIST AI 600-1, NIST Privacy Framework, OWASP ASVS, WCAG 2.2 y OMS. Se distribuyen por el catálogo existente; conjuntamente alcanzan las dieciséis especialistas, no todas las fuentes de cada especialista. Se registran solo mediante el Write Gate existente, como pending_review. El hash identifica la nota curada, no el documento remoto. El sistema no simula una revisión SYNTIA, no aprueba, publica, autoriza acciones ni obtiene cambios de fuentes automáticamente. Las nuevas propuestas de esta categoría conservan estado pendiente tras una revisión interna favorable hasta decisión owner. El Review Gate exige revisión interna SYNTIA vinculada por digest a la nota exacta antes de permitir publicación AAL2; los destinos se toman del contrato de la nota, no de parámetros libres. Un ID determinista reservado únicamente por el servidor permite usar la clave primaria existente para evitar repetir una nota incluso si una revisión termina concurrentemente; las lecturas usan conteos exactos para detectar respuestas parciales. El registro interno identifica una decisión del gate, no demuestra inferencia de un modelo. Revisión interna real y publicación owner, adquisición periódica de fuentes nuevas, alertas proactivas y pruebas de competencia comparativas son tramos siguientes.
