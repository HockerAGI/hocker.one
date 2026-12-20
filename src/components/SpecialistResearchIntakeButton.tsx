"use client";
import {useState} from "react";
import {useRouter} from "next/navigation";

export default function SpecialistResearchIntakeButton(){
  const router=useRouter();
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState("");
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
  return <div className="space-y-2">
    <p className="text-sm text-slate-300">Las primeras notas de fuentes oficiales fueron investigadas y preparadas para revisión. El envío solo crea hasta tres propuestas pendientes; no aprueba ni publica conocimientos. Se requiere el propietario.</p>
    <button className="hocker-button-secondary" type="button" disabled={busy} onClick={submit}>{busy?"Enviando…":"Enviar propuestas a revisión"}</button>
    {message?<p role="status" className="text-sm text-slate-200">{message}</p>:null}
  </div>;
}
