/** Hand-written Tavily search response whose `results` entries have the wrong shape. */
export const tavilySearchSchemaMismatch = {
  query: "freelancers late invoice payments",
  results: [{ title: 42, url: ["https://www.reddit.com/r/freelance/"], content: null }],
};
