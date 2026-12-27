"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";

export default function SpecialistResearchIntakeButton({secondReady=false,renewalReady=false,renewalReviewReady=false}:{secondReady?:boolean;renewalReady?:boolean;renewalReviewReady?:boolean}){
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
  const [secondSubmitted,setSecondSubmitted]=useState(false);
  const [renewalSubmitted,setRenewalSubmitted]=useState(false);
  const [renewalReviewSubmitted,setRenewalReviewSubmitted]=useState(false);
  async function submit(){
    if(busy)return;
    setBusy(true);setMessage("");
    try{
      const response=await fetch("/api/agi/runtime/memory/review",{
        method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},
        body:JSON.stringify({project_id:"hocker-one",action:"queue_specialist_research",confirm:true}),
      });
      const result=await response.json();
      if(response.ok&&result.ok===true){
        setMessage(`Propuestas nuevas: ${result.proposed ?? 0}. Restantes: ${result.remaining ?? 0}. No se publicó memoria.`);
        router.refresh();
      }else{
        setMessage(response.status===401||response.status===403?"Se requiere sesión owner verificada con segundo factor.":"No se confirmó la recepción completa. Consulta la cola antes de volver a enviar.");
        router.refresh();
      }
    }catch{setMessage("No se confirmó el resultado. Consulta la cola antes de realizar otra acción.");router.refresh();}
    finally{setBusy(false);}
  }
  async function secondTrial(){
    if(busy||secondSubmitted||!secondReady)return;
    setBusy(true);setSecondSubmitted(true);setMessage("");
    try {
      const response=await fetch("/api/agi/runtime/memory/review",{
        method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},
        body:JSON.stringify({project_id:"hocker-one",action:"run_specialist_advisory_v2",confirm:true}),
      });
      const result=await response.json();
      setMessage(response.ok&&result.status==="verified_advisory"?
        "Segunda prueba verificada. La evaluación no aprueba ni publica conocimiento.":
        response.status===401||response.status===403?
        "Se requiere sesión de propietario con segundo factor. No se ejecutó la prueba.":
        "La segunda prueba no quedó confirmada. Consulta su estado; no la repitas.");
    }catch{setMessage("Resultado no confirmado. Consulta el estado antes de cualquier otra acción; no se repetirá automáticamente.");}
    finally{setBusy(false);router.refresh();}
  }
  async function renew(){
    if(busy||renewalSubmitted||!renewalReady)return;
    setBusy(true);setRenewalSubmitted(true);setMessage("");
    try{
      const response=await fetch("/api/agi/runtime/memory/review",{
        method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},
        body:JSON.stringify({project_id:"hocker-one",action:"queue_sre_specialist_renewal",confirm:true}),
      });
      const result=await response.json();
      setMessage(response.ok&&result.ok===true&&result.proposed===1?
        "Nueva propuesta de Google SRE registrada. No se aprobó ni publicó conocimiento.":
        response.status===401||response.status===403?
        "Se requiere sesión de propietario con segundo factor. No se autorizó la renovación.":
        "No se confirmó una nueva propuesta. Consulta la cola antes de otra acción; no se repetirá automáticamente.");
    }catch{setMessage("Resultado no confirmado. Consulta la cola; no se repetirá automáticamente.");}
    finally{setBusy(false);router.refresh();}
  }
  async function reviewRenewal(){
    if(busy||renewalReviewSubmitted||!renewalReviewReady)return;
    setBusy(true);setRenewalReviewSubmitted(true);setMessage("");
    try{
      const response=await fetch("/api/agi/runtime/memory/review",{
        method:"POST",credentials:"same-origin",headers:{"content-type":"application/json"},
        body:JSON.stringify({project_id:"hocker-one",action:"run_sre_renewal_review",confirm:true}),
      });
      const result=await response.json();
      setMessage(response.ok&&result.status==="verified_renewal_review"?
        "Revisión independiente verificada. El conocimiento no fue aprobado ni publicado.":
        response.status===401||response.status===403?
        "Se requiere sesión de propietario con segundo factor. No se autorizó la revisión.":
        "La revisión no quedó confirmada. Consulta su estado antes de realizar otra acción; no se repetirá automáticamente.");
    }catch{setMessage("Resultado no confirmado. Consulta su estado antes de realizar otra acción; no se repetirá automáticamente.");}
    finally{setBusy(false);router.refresh();}
  }
  return <div className="space-y-2">
    <p className="text-sm text-slate-300">Las primeras notas de fuentes oficiales fueron investigadas y preparadas para revisión. El envío solo crea hasta tres propuestas pendientes; no aprueba ni publica conocimientos. Se requiere el propietario.</p>
    <button className="hocker-button-secondary" type="button" disabled={busy} onClick={submit}>{busy?"Enviando…":"Enviar propuestas a revisión"}</button>
    {secondReady?<div className="space-y-2"><p className="text-sm text-slate-300">Segunda prueba de SYNTIA: una consulta a la fuente oficial Google SRE y como máximo una evaluación gratuita; sin aprobación ni publicación. Requiere sesión de propietario con segundo factor.</p><button className="hocker-button-secondary" type="button" disabled={busy||secondSubmitted} onClick={secondTrial}>{busy?"Procesando…":"Confirmo ejecutar la segunda prueba de SYNTIA"}</button></div>:null}
    {renewalReady?<div className="space-y-2"><p className="text-sm text-slate-300">Google SRE venció. La renovación consulta otra vez la fuente y crea una única propuesta nueva para NOVA y HOSTIA si la revisión comprobada no cambió. No repite pruebas ni publica conocimiento.</p><button className="hocker-button-secondary" type="button" disabled={busy||renewalSubmitted} onClick={renew}>{busy?"Procesando…":"Confirmo renovar la fuente Google SRE"}</button></div>:null}
    {renewalReviewReady?<div className="space-y-2"><p className="text-sm text-slate-300">SYNTIA revisará únicamente la propuesta renovada de Google SRE. No repite las pruebas anteriores y no aprueba ni publica conocimiento. Requiere sesión de propietario con segundo factor.</p><button className="hocker-button-secondary" type="button" disabled={busy||renewalReviewSubmitted} onClick={reviewRenewal}>{busy?"Procesando…":"Confirmo revisar la propuesta renovada de Google SRE"}</button></div>:null}
    {message?<p role="status" className="text-sm text-slate-200">{message}</p>:null}
  </div>;
}
