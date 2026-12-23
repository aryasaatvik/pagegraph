import { defineFacts, fact } from "pagegraph";

export const facts = defineFacts({
  starter: fact.money(9, { per: "month" }),
  credits: fact.number(1200),
});
