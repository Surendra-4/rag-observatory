import { FilesRoom } from "@/components/files/FilesRoom";
import { FilesPlate } from "@/components/plates/FilesPlate";

export const metadata = { title: "Files" };

export default function Page() {
  return <FilesRoom plate={<FilesPlate className="h-[12.5rem] w-auto" />} />;
}
