import { begins } from "@/lib/going";

/** Next.js calls this when somebody sets out for another page of the site. Nothing is measured or sent. */
export const onRouterTransitionStart = (address: string): void => begins(address);
