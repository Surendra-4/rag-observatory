import { FilesRoom } from "@/components/files/FilesRoom";
import { NewHere } from "@/components/files/NewHere";
import { FilesPlate } from "@/components/plates/FilesPlate";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/files", title: "Files" });

export default function Page() {
  return (
    <>
      <NewHere />
      <FilesRoom plate={<FilesPlate className="h-[12.5rem] w-auto" />} />
    </>
  );
}
