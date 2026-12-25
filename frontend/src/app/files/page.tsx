import { FilesRoom } from "@/components/files/FilesRoom";
import { FilesPlate } from "@/components/plates/FilesPlate";
import { pageMeta } from "@/lib/seo/meta";

export const metadata = pageMeta({ kind: "room", path: "/files", title: "Files" });

export default function Page() {
  return <FilesRoom plate={<FilesPlate className="h-[12.5rem] w-auto" />} />;
}
