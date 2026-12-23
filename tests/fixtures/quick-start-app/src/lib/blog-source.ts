/** Stands in for the content loader a real app already has, such as Fumadocs. */
export const blogSource = {
  getPages: () => [
    {
      url: "/blog/hello-world",
      data: {
        title: "Hello, world",
        description: "The first post.",
        date: "2026-09-29",
        related: ["/pricing"],
        image: { url: "/og/pricing.png" },
      },
    },
  ],
};
