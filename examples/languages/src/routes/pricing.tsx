import { Await, createFileRoute } from "@tanstack/react-router";
import { Fact, ForAgents, Plural, T, Title, useLanguage, useT, Var } from "pagegraph/react";
import { Suspense, useState } from "react";

import { seo } from "../seo";

const features = [
  { title: "Batch export", body: "Download every size in one archive." },
  { title: "Team library", body: "Share icons with people you invite." },
];

const plans = [
  { id: "monthly", label: "Monthly", detail: "Cancel at any time." },
  { id: "yearly", label: "Yearly", detail: "Two months free when you pay for a year." },
];

export const Route = createFileRoute("/pricing")({
  staticData: {
    seo: {
      kind: "page",
      sitemap: { priority: 0.9, changeFrequency: "monthly" },
      head: {
        title: "Pricing",
        description: "Simple pricing for teams of any size.",
        faqs: [
          { question: "Can I cancel?", answer: "Yes, at any time." },
          { question: "Do credits expire?", answer: "No. They stay on your account." },
        ],
      },
    },
  },
  loader: () => ({
    icons: 12,
    // Streams after the first HTML.
    testimonial: new Promise<{ author: string }>((resolve) => {
      setTimeout(() => resolve({ author: "Ada" }), 150);
    }),
  }),
  head: seo.head,
  component: Pricing,
});

function Pricing() {
  const { icons, testimonial } = Route.useLoaderData();
  const t = useT();
  const language = useLanguage();
  const [selected, setSelected] = useState("monthly");
  const money = new Intl.NumberFormat(language, { style: "currency", currency: "USD" });
  return (
    <main>
      <h1>
        <Title>
          Simple <em>pricing</em>
        </Title>
      </h1>
      <img src="/chart.svg" alt={t("A chart comparing the {count} plans", { count: 2 })} />
      <p id="rich">
        <T>
          Read <strong>our</strong> <a href="/features">full feature list</a> or{" "}
          <a href="/about">
            learn <em>about us</em>
          </a>
          .
        </T>
      </p>
      <p id="fact">
        <T>
          Starter costs <Fact id="starter" /> and includes <Fact id="credits" /> credits.
        </T>
      </p>
      <p id="plural">
        <T>
          You have <Plural name="icons" value={icons} one="# icon" other="# icons" /> left.
        </T>
      </p>
      <p id="money">
        <T>
          Extra credits cost <Var name="price">{money.format(1234.5)}</Var>.
        </T>
      </p>
      <ul>
        {features.map((feature) => (
          <li key={feature.title}>
            <h2>
              <T>{feature.title}</T>
            </h2>
            <p>
              <T>{feature.body}</T>
            </p>
          </li>
        ))}
      </ul>
      <div role="tablist">
        {plans.map((plan) => (
          <button
            key={plan.id}
            type="button"
            role="tab"
            aria-selected={plan.id === selected}
            onClick={() => setSelected(plan.id)}
          >
            <T>{plan.label}</T>
          </button>
        ))}
      </div>
      <p id="plan">
        <T>{plans.find((plan) => plan.id === selected)?.detail}</T>
      </p>
      {/* Only the selected plan renders. Listing every one here lets the build read them all. */}
      <ForAgents>
        {plans.map((plan) => (
          <T key={plan.id}>{plan.detail}</T>
        ))}
      </ForAgents>
      <Suspense
        fallback={
          <p id="waiting">
            <T>Loading a review…</T>
          </p>
        }
      >
        <Await promise={testimonial}>
          {({ author }) => (
            <p id="review">
              <T>
                “It paid for itself in a week,” says <Var name="author">{author}</Var>.
              </T>
            </p>
          )}
        </Await>
      </Suspense>
    </main>
  );
}
