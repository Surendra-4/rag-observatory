import { LearnPage } from "@/components/learn/LearnPage";
import { LearnPlate } from "@/components/plates/LearnPlate";

export const metadata = { title: "How it works" };

export default function Page() {
  return <LearnPage plate={<LearnPlate className="h-[12.5rem] w-auto" />} />;
}
