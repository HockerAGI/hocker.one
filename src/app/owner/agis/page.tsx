import { redirect } from "next/navigation";
import { requirePrivateSession } from "@/lib/require-private-session";

export const dynamic = "force-dynamic";
export const revalidate = 0;

// Keep the legacy private Owner entry point while using the canonical AGI view.
export default async function OwnerAgisPage() {
  await requirePrivateSession();
  redirect("/agis");
}
