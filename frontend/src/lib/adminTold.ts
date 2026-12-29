import { toldUnder } from "./usageTold";

/** That the admin can see an account's name, address and how much it is used. */
export const { setTold: setAdminTold, forgetTold: forgetAdminTold, useTold: useAdminTold } = toldUnder("rag_admin_told_");
