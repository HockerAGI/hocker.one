# Hocker One

Hocker One es el **control plane privado y gobernado** del ecosistema HOCKER. Centraliza NOVA, las 16 AGIs canónicas, aprobaciones Owner, evidencia operativa, integraciones y superficies de administración sin convertir el chat en autoridad de escritura.

## Arquitectura actual

- **NOVA primaria:** `/chat` es la experiencia inmersiva de conversación. Hocker One intenta resolver el flujo ordinario desde su runtime unificado.
- **Fallback dedicado:** `nova.agi` permanece como compatibilidad/supervivencia. No debe tratarse como runtime certificado sin deployment/revision, readiness, logs y E2E verificables.
- **AGIs:** `/agis` muestra estado y decisión primero; una sola acción Owner coordina la certificación resumible. La evidencia técnica vive en detalle progresivo.
- **Persistencia:** Supabase mantiene Auth, estado durable, ejecuciones, feedback, evidencia y contratos RLS/RPC. Compartir proyecto no elimina boundaries de rol/proyecto.
- **Owner Gate:** acciones materiales, relajación de safeguards y certificación crítica permanecen protegidas. `allow_actions=false` es el baseline de las 16 AGIs.
- **Native Tool Fabric:** las capacidades MCP llegan al modelo como native function tools; NOVA descubre herramientas y AGIs por capability/contexto sin selección manual ordinaria.
- **AGI federation:** NOVA puede delegar a AGIs especialistas mediante la cola canónica de tareas/runs, con lineage y límites; SYNTIA reutiliza el Learning Extractor/Memory Mirror para conocimiento selectivo.
- **Web Research:** el runtime admite búsqueda nativa del proveedor y citas normalizadas cuando hay una ruta autorizada y configurada. El modo `AGI_ZERO_CREDIT_ONLY` la rechaza; código presente no demuestra un proveedor vivo.
- **Dynamic MCP:** futuros providers pueden entrar por manifest gobernado y HTTPS allowlist sin crear otro registry.
- **Operating Loop:** Work Session, Research, Candidate y Approval son una envoltura de orquestación sobre stores/gates existentes; no crean una segunda autoridad.
- **Proveedores:** Gateway, modelos y conectores son reemplazables; provider/model son telemetría, no identidad pública ni autorización.

## Navegación privada

La interfaz usa seis destinos conceptuales en escritorio: **Inicio, NOVA, Trabajo, Ecosistema, Operación y Más**. En móvil se compacta a cinco: **Inicio, NOVA, Trabajo, Ecosistema y Más**.

No se deben reintroducir menús técnicos permanentes, tarjetas duplicadas o controles de workspace que no ayuden a decidir. La búsqueda global conserva acceso a rutas secundarias sin saturar el shell.

## Certificación AGI

La versión de scoring vigente en código es **`score-v5`**. La certificación sólo puede derivarse de evidencia del suite/scoring vigente y referencias de ejecución verificables.

- evidencia `score-v1` / `score-v2` = histórica;
- evidencia histórica no se reescribe ni se promociona silenciosamente a `score-v5`;
- snapshot parcial = fail closed;
- ceremonia Owner requiere AAL2 real;
- no insertar filas de eval manualmente;
- ninguna prueba de certificación puede ejecutar writes externos.

## Requisitos

- Node.js **22.x**
- npm con `package-lock.json`
- proyecto Supabase configurado para el entorno correspondiente

## Desarrollo local

```bash
npm ci
npm run dev
```

Antes de proponer un merge funcional:

```bash
npm test
npm run typecheck
npm run lint
npm run build
npm audit
```

CI usa instalación reproducible y ejecuta esos gates de forma secuencial. Los workflows Android se activan sólo para superficies Android/PWA relevantes y Lighthouse Diagnostics es manual.

## Seguridad y evidencia

- No guardar secrets ni shared Owner keys en cliente.
- No usar un Preview histórico como evidencia de un SHA nuevo.
- No confundir adapter/configuración con conexión verificada.
- No ampliar grants/RLS para silenciar Supabase Advisor.
- Un `unused_index` de Advisor es una señal de investigación; no implica `DROP INDEX` automático.
- Leaked Password Protection sigue desactivada y visible como limitación del plan Supabase Free; no se considera corregida ni se oculta el riesgo. Reabrir su activación si cambia el plan o el alcance de seguridad.

## Continuidad

Orden recomendado para recuperar contexto:

1. `AGENTS.md`
2. `docs/operations/INDEX.md`
3. [`docs/operations/LAST_KNOWN_STATE.md`](docs/operations/LAST_KNOWN_STATE.md): estado operativo vigente, evidencias, hitos que no se deben repetir y siguiente paso.
4. [Issue #306](https://github.com/HockerAGI/hocker.one/issues/306): registro de evidencias, no una orden para reabrir o repetir.
5. [`docs/00-governance/HOCKER_DEVELOPMENT_LEDGER.md`](docs/00-governance/HOCKER_DEVELOPMENT_LEDGER.md): historial cronológico que se complementa sin borrar los registros anteriores.
6. Reconsultar GitHub, Vercel, Supabase y proveedores mutables necesarios antes de actuar.

Hito anterior (27 dic 2026): [segunda prueba real de SYNTIA verificada](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8120714556), con un único intento y sin publicar conocimiento. Ambos pilotos quedan consumidos; no reejecutarlos. El siguiente paso es renovar las fuentes con evidencia real y revisar el conocimiento bajo los controles existentes, no activar acciones ni aprobarlo automáticamente. Actualizar los documentos existentes solo tras un hito realmente verificado.

Hito anterior verificado (27 dic 2026, despliegue previo a la renovación): [#537, renovación gobernada inicial de SYNTIA](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8126680773), disponible en producción. No equivale a una renovación ya ejecutada ni a conocimiento aprobado. Cuando venza la propuesta Google SRE (10:36 Tijuana), el Owner autenticado con segundo factor podrá confirmar una sola vez desde [Memoria](https://hockerone.vercel.app/memory/review); no repetir si el resultado es incierto. Revisar las evidencias y el paso siguiente en la tarjeta vigente. Cada éxito en `main` exige complementar los documentos canónicos ya existentes, conservar su historia, comprobar su publicación y no crear archivos de continuidad redundantes.

Hito anterior verificado (27 dic 2026, 14:25 Tijuana): [primera renovación real de Google SRE](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8132012204), una nueva propuesta para NOVA/HOSTIA con evidencia y vigencia comprobadas hasta el 3 de enero de 2027 a las 14:21 Tijuana. La confirmación Owner ya fue realizada y el resultado se verificó en Supabase; **no repetirla**. No se aprobó ni publicó conocimiento. Siguiente paso: desarrollar y comprobar la revisión independiente vinculada a esa nueva propuesta, sin reutilizar las evaluaciones anteriores ni eludir los controles de publicación.

Hito anterior de despliegue verificado (27 dic 2026, 14:56 Tijuana; instrucciones históricas ya ejecutadas): [#540, revisión independiente de la propuesta renovada de Google SRE](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8132569259), integrada en `main` y producción, 674/674 pruebas superadas. La propuesta sigue pendiente, sin aprobación ni publicación. **No ejecutar de nuevo la renovación ni las dos pruebas anteriores**. Siguiente paso: el Owner inicia sesión con segundo factor en [Memoria / Revisión](https://hockerone.vercel.app/memory/review) y pulsa **Confirmo revisar la propuesta renovada de Google SRE** una sola vez antes del vencimiento (3 enero 2027, 14:21 Tijuana). Si falta el botón, se produce un error o el resultado es incierto, no repetir; reconciliar el estado persistido. Aún no se ha realizado esta nueva revisión en producción; incluso un resultado favorable es orientativo, no autoriza aprobar/publicar. Consultar la tarjeta vigente y el recibo exacto de #306 para los límites y revisión posterior.

Hito operativo anterior verificado (27 dic 2026, 15:15 Tijuana): [ejecución real de revisión independiente SYNTIA](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8132989756), una sola ejecución completada y comprobada en Supabase, 1179 tokens. **Integridad de evidencia correcta; calidad semántica no aprobada:** la fuente oficial sí menciona tres elementos que el modelo afirmó ausentes. No se aprobó ni publicó conocimiento. Sucesor aún pendiente, vencimiento 3 enero 2027 14:21 Tijuana. No repetir la revisión ni los pilotos/renovación anteriores. Siguiente paso: mecanismo separado de corrección y verificación de afirmaciones contra los pasajes exactos, manteniendo el bloqueo de publicación y el control del propietario. No se requiere otra acción del propietario ahora. Consultar el recibo y tarjeta vigente.

Hito anterior verificado (27 dic 2026, 17:42 Tijuana): [#543 corrección basada en los pasajes exactos de Google SRE](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8135834167), en `main` y producción, 677/677 pruebas aprobadas. Ocho afirmaciones contrastadas; la evaluación original se conserva con su error. Es una corrección acotada de solo lectura, no una aprobación, publicación, nueva evaluación ni certificación general. No repetir las pruebas o renovación consumidas. Próximo paso: autoridad de revisión separada según la tarjeta vigente, con publicación todavía bloqueada. No se necesita otra confirmación del propietario.

Hito anterior verificado (27 dic 2026, 18:15 Tijuana): [#545 protección de la autoridad de revisión](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8136481855), en `main` y producción, 678/678 pruebas aprobadas. La propuesta Google SRE permanece pendiente: las credenciales internas compartidas ya no pueden registrar decisiones genéricas sobre su revisión; el propietario autenticado conserva la facultad de detenerla, nunca de presentarse como revisor independiente. No se concedieron permisos nuevos ni se publicó conocimiento. Siguiente paso autorizado por el propietario: preparar la identidad revisora independiente de VERTX, verificable y de alcance limitado, sin activarla ni publicar conocimiento; decisión final del propietario separada. Consultar la tarjeta vigente. No repetir pilotos, renovación ni revisión consumidos.

Hito anterior verificado (28 dic 2026, 12:44 Tijuana): [#550 preparación de verificación independiente VERTX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8163739183), en `main` y producción, 683/683 pruebas aprobadas. Preparada la comprobación de firmas y evidencias exactas; identidad no habilitada, sin registro de uso único, revisión formal, aprobación ni publicación. SYNTIA mantiene pendiente la propuesta renovada, sin repetir su evaluación. Además, dos actualizaciones compatibles integradas y TypeScript 7 rechazado por incompatibilidad. Solo `main`, sin PR abiertas al corte. El siguiente paso es preparar el registro de uso único y el revisor aislado; consultar la tarjeta vigente.

Hito anterior verificado (28 dic 2026, 15:35 Tijuana): [#552 evidencia de especialización y preparación de VERTX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8167951825), en `main` y producción, 689/689 pruebas aprobadas. El panel distingue certificación de alcance histórico, fuentes vigentes aprobadas y atención operativa. 16 AGIs, 48/48 casos históricos de alcance, pero 0/16 planes especializados completos y 0/58 asignaciones de conocimiento vigente aprobado al corte. Tres notas consultadas (14 asignaciones) preparadas en solo lectura, no enviadas ni aprobadas. Contrato de reserva/recibo VERTX validado; aún sin identidad activa, consumo atómico ni revisión independiente real. Siguiente paso: transacción de un solo uso, identidad aislada y pruebas de especialidad por AGI según tarjeta vigente. Sin publicación de conocimiento o permisos generales. Solo main, cero PR abiertas en el corte funcional.

Último hito verificado (1 ene 2027, 20:35 Tijuana): [#566, seguridad del conocimiento y evidencia de HOSTIA, VERTX y JURIX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8298967177), en `main` y producción; 766/766 pruebas, cero vulnerabilidades reportadas, revisión independiente y acceso protegido/móvil aprobados. SYNTIA exige metadatos de seguridad explícitos y destinatarios exactos; HOSTIA mide intervalos observados sin afirmar disponibilidad continua; VERTX comprueba que los cinco tiempos de reserva coincidan; JURIX prepara la comprobación de respuesta firmada reciente sin firmante externo activo. 16 AGIs, sin nuevos permisos, revisión independiente real de conocimiento, publicación ni certificación plena. Siguiente paso: [ficha de recuperación](docs/operations/LAST_KNOWN_STATE.md); no repetir las verificaciones ya cerradas.

Hito anterior verificado (1 ene 2027, 12:52 Tijuana): [#564, continuidad de NOVA/SYNTIA, cobertura HOSTIA y protección VERTX/JURIX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8290682510), en `main` y producción; 757/757 pruebas aprobadas, cero vulnerabilidades reportadas, revisión independiente, acceso protegido y Android aprobados. NOVA conserva referencias reales del chat y no cambia de proveedor ante resultados inciertos; HOSTIA distingue observaciones puntuales de disponibilidad continua; VERTX evita incrementos simultáneos incorrectos; JURIX comprueba avance de registros, no dispone aún de firma/registro externo independiente. 14/14 comprobaciones puntuales correctas con cobertura nominal 3.78%; no equivale a disponibilidad del 100%. Capacitor sin degradar; sin permisos, publicación de conocimiento, APK de producción ni certificación plena. Siguiente paso: validar las funciones restantes con evidencia real, ver [ficha de recuperación](docs/operations/LAST_KNOWN_STATE.md).

Hito anterior verificado (30 dic 2026, 14:52 Tijuana): [#562 continuidad de NOVA/SYNTIA, reconciliación VERTX, verificador JURIX y evaluación ampliada de Curvewind](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8237192599), en `main` y producción; 740/740 pruebas, cero vulnerabilidades reportadas, revisión independiente y pruebas protegidas/Android aprobadas. Las tres propuestas privadas históricas siguen pendientes; sin publicación o nueva autoridad. Se corrigieron dos dependencias compatibles sin modificar Capacitor. Curvewind aún no supera la predicción de cero tareas; el verificador JURIX está preparado, no conectado a un registro externo real. No es certificación plena. Consulta la [ficha de recuperación](docs/operations/LAST_KNOWN_STATE.md) para evidencia y siguientes pasos.

Hito anterior verificado (30 dic 2026, 08:48 Tijuana): [#560 especialización verificable, privacidad del chat, reconciliación de escritura y seguridad de dependencias](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8227934566), en `main` y producción; 732/732 pruebas aprobadas y cero vulnerabilidades reportadas. SYNTIA protege rutas de respaldo y evita repetir resultados inciertos; JURIX distingue registros no firmados de una cadena comprobada localmente; VERTX detiene conflictos sin repetir escrituras. Curvewind dispone de una comparación reproducible con datos reales: aún no supera las referencias simples, por lo que no se certifica. Pruebas móviles y Android aprobadas, sin publicar APK de producción ni conceder autoridad adicional. Consulta el estado y próximos pasos en [LAST_KNOWN_STATE](docs/operations/LAST_KNOWN_STATE.md).

Hito previo verificado (29 dic 2026, 09:20 Tijuana): [#558 identidad de las 16 AGIs, privacidad SYNTIA, integridad JURIX y coordinación VERTX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8193746007), en `main` y producción; 722/722 pruebas aprobadas y cero vulnerabilidades reportadas. Las identidades explícitas inválidas se rechazan, el contexto privado exige consentimiento y pertenencia vigentes, y las nuevas firmas preservan el contenido e identidad del registro. VERTX supera pruebas de coordinación entre escritores en PostgreSQL aislado; no se activó una identidad ni una transacción independiente en producción. No equivale a certificación integral de las especialidades ni aprobación/publicación de conocimiento. Consultar los pendientes en [LAST_KNOWN_STATE](docs/operations/LAST_KNOWN_STATE.md).

Hito anterior (28 dic 2026, 21:53 Tijuana): [#556 seguridad de delegación NOVA, memoria SYNTIA, auditoría JURIX y laboratorio VERTX](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8175998045), en `main` y producción, 708/708 pruebas aprobadas. NOVA controla los ocho intentos máximos por conversación desde el servidor; SYNTIA revalida vigencia y privacidad de la fuente original; JURIX distingue evidencia firmada de historial sin firma o incompleto; VERTX supera los controles adicionales de privilegios, alias y concurrencia en PostgreSQL aislado. No equivale a certificación integral ni revisión o publicación de conocimiento; no hay identidad VERTX activa ni nueva autorización general. Consultar el estado y siguiente paso en [LAST_KNOWN_STATE](docs/operations/LAST_KNOWN_STATE.md).

Hito anterior verificado (28 dic 2026, 20:54 Tijuana): [#554 especialización NOVA, HOSTIA, NUMIA y transacción VERTX aislada](https://github.com/HockerAGI/hocker.one/issues/306#issuecomment-8174764396), en `main` y producción, 698/698 pruebas aprobadas. NOVA: cinco delegaciones históricas conciliadas, nuevas trazas vinculadas sin repetir ni reescribir las anteriores. HOSTIA: cuarta nota oficial de observabilidad, sin envío ni aprobación (15 asignaciones preparadas en total). NUMIA: consumo inválido no se interpreta como válido ni coste desconocido como cero. VERTX: reserva y consumo de uso único probados con PostgreSQL 17.6 real aislado; no migración, principal, firma independiente real ni autoridad de publicación en producción. Sucesor pendiente; 0/58 asignaciones de conocimiento aprobado vigente. Solo main y cero PR abiertas al corte funcional. Próximo paso: revisar seguridad, bloqueos y permisos de la transacción productiva y preparar identidad aislada, con autorización separada antes de aprovisionar; avanzar pruebas individuales de especialidad en paralelo. No repetir hitos consumidos; consultar tarjeta vigente.

El corte del 1 de diciembre, el handoff de septiembre y los cierres de agosto son evidencia histórica, no punteros de producción actual.

La jerarquía de verdad es: **producción/configuración y evidencia conectada > `main`/migraciones > contratos ejecutables > documentación canónica > visión/historia**.

## Regla de depuración

Todo elemento existente se clasifica así: aporta y sigue vigente → conservar; aporta pero quedó viejo → reconstruir/adaptar; se solapa → fusionar; no ayuda a comprender, operar, recuperar o auditar → eliminar/descartar.

## Operating Loop v1

El primer slice contractual está integrado en `main`: Work Session state machine, ResearchRecord, ExecutionCandidate, ApprovalEnvelope, WorkSessionEnvelope y hashing determinista. Los siguientes slices deben reutilizar la infraestructura existente y validar primero que no exista ya una implementación equivalente.

