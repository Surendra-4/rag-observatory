import { WhereTo } from "@/components/layout/WhereTo";
import { PageHeader } from "@/components/ui/Page";

export const metadata = { title: "Page not found" };

/** In the frame of whoever came here, as every page that is open to everyone. */
export default function NotFound() {
  return (
    <>
      <PageHeader title="There is no page here" description="The address may be old or mistyped. These are the places there are." />
      <WhereTo />
    </>
  );
}
