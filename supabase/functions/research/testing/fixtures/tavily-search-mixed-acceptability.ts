/**
 * Hand-written Tavily search response for a `community` search mixing acceptable and
 * unacceptable results: lookalike hosts, a non-HTTP scheme, a duplicate URL, over-long
 * text, and control characters. Use with sourceType "community"; the GitHub entry
 * exercises the path rule when used with "developer_issues".
 */
export const LONG_TITLE = "T".repeat(350);
export const LONG_SNIPPET = "S".repeat(2500);

export const tavilySearchMixedAcceptability = {
  query: "freelancers late invoice payments",
  results: [
    {
      title: "Accepted subdomain",
      url: "https://Old.Reddit.com/r/freelance/comments/1/late_payments/",
      content: "First accepted result.",
      score: 0.9,
    },
    {
      title: "Lookalike suffix",
      url: "https://evilreddit.com/r/freelance/",
      content: "Host ends with the domain text but is not a subdomain.",
      score: 0.8,
    },
    {
      title: "Lookalike prefix",
      url: "https://reddit.com.evil.io/r/freelance/",
      content: "Domain appears as a label of another host.",
      score: 0.7,
    },
    {
      title: "Userinfo trick",
      url: "https://reddit.com@evil.io/r/freelance/",
      content: "The real host is evil.io.",
      score: 0.7,
    },
    {
      title: "Non-HTTP scheme",
      url: "ftp://reddit.com/r/freelance/",
      content: "Scheme is not http or https.",
      score: 0.6,
    },
    {
      title: "Outside the domain list",
      url: "https://example.com/blog/late-payments",
      content: "Host is not in the community list.",
      score: 0.6,
    },
    {
      title: "Not a URL",
      url: "not a url",
      content: "Does not parse.",
      score: 0.5,
    },
    {
      title: "Duplicate (second occurrence)",
      url: "https://Old.Reddit.com/r/freelance/comments/1/late_payments/",
      content: "Same URL as the first result; must be dropped.",
      score: 0.5,
    },
    {
      title: LONG_TITLE,
      url: "https://www.quora.com/Why-do-clients-pay-late",
      content: LONG_SNIPPET,
      score: 0.4,
    },
    {
      title: "Control\u0000 chars\u0007 and\ttabs",
      url: "https://www.indiehackers.com/post/late-payments",
      content: "Line one\nLine\u009F two\u007F with\u0001 controls.",
      score: 0.3,
    },
    {
      title: "GitHub path without issues segment",
      url: "https://github.com/example/project/blob/main/README.md",
      content: "Only qualifies for developer_issues when the path has /issues/ or /discussions/.",
      score: 0.2,
    },
    {
      title: "GitHub issue",
      url: "https://github.com/example/project/issues/42",
      content: "An issue thread.",
      score: 0.2,
    },
  ],
};
