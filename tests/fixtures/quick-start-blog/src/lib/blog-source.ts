/** Stands in for the content loader a real app already has, such as Fumadocs. */
export const blogSource = {
  getPages: () => [
    {
      url: "/blog/hello-world",
      data: {
        title: "Hello, world",
        description: "Why we started Example and what we plan to build next.",
        date: "2026-09-29",
      },
    },
  ],
};
