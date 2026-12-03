import { describe, expect, it } from "vitest";

import { isAcceptableExtractionUrl } from "./url-guard.ts";

// Feature: provider-integration, Property 4: The URL_Guard accepts or rejects a URL exactly according to Requirement 6
// Fixed labeled list: no property-testing library is used.

interface Case {
  readonly label: string;
  readonly url: string;
  readonly accepted: boolean;
}

function urlOfLength(length: number): string {
  const prefix = "https://example.com/";
  return prefix + "a".repeat(length - prefix.length);
}

const cases: readonly Case[] = [
  // 6.1 scheme and length
  { label: "6.1 http scheme accepted", url: "http://example.com/", accepted: true },
  { label: "6.1 https scheme accepted", url: "https://example.com/path?q=1#f", accepted: true },
  { label: "6.1 2048-char URL accepted", url: urlOfLength(2048), accepted: true },
  { label: "6.1 2049-char URL rejected", url: urlOfLength(2049), accepted: false },
  { label: "6.1 ftp scheme rejected", url: "ftp://example.com/file", accepted: false },
  { label: "6.1 javascript scheme rejected", url: "javascript:alert(1)", accepted: false },
  { label: "6.1 relative URL rejected", url: "/relative/path", accepted: false },
  { label: "6.1 empty string rejected", url: "", accepted: false },

  // 6.2 user info
  { label: "6.2 username rejected", url: "https://user@example.com/", accepted: false },
  {
    label: "6.2 username and password rejected",
    url: "https://user:pw@example.com/",
    accepted: false,
  },
  { label: "6.2 '@' in path accepted", url: "https://example.com/@user", accepted: true },

  // 6.3 hostnames
  { label: "6.3 localhost rejected", url: "http://localhost/", accepted: false },
  { label: "6.3 localhost. rejected", url: "http://localhost./", accepted: false },
  { label: "6.3 *.localhost rejected", url: "http://app.localhost/", accepted: false },
  { label: "6.3 *.local rejected", url: "http://printer.local/", accepted: false },
  { label: "6.3 *.internal rejected", url: "http://db.internal/", accepted: false },
  { label: "6.3 *.arpa rejected", url: "http://1.0.0.127.in-addr.arpa/", accepted: false },
  { label: "6.3 dotless host rejected", url: "http://intranet/", accepted: false },
  { label: "6.3 suffix lookalike accepted", url: "http://localhost.example.com/", accepted: true },
  {
    label: "6.3 'internal' as a label prefix accepted",
    url: "http://internal.example.com/",
    accepted: true,
  },

  // 6.4 IPv4 ranges: rejected inside, accepted just outside
  { label: "6.4 0.0.0.0 unspecified rejected", url: "http://0.0.0.0/", accepted: false },
  { label: "6.4 0.1.2.3 'this network' rejected", url: "http://0.1.2.3/", accepted: false },
  { label: "6.4 1.0.0.1 accepted", url: "http://1.0.0.1/", accepted: true },
  { label: "6.4 10.0.0.1 private rejected", url: "http://10.0.0.1/", accepted: false },
  { label: "6.4 10.255.255.255 private rejected", url: "http://10.255.255.255/", accepted: false },
  { label: "6.4 9.255.255.255 accepted", url: "http://9.255.255.255/", accepted: true },
  { label: "6.4 11.0.0.1 accepted", url: "http://11.0.0.1/", accepted: true },
  { label: "6.4 100.64.0.1 CGNAT rejected", url: "http://100.64.0.1/", accepted: false },
  { label: "6.4 100.127.255.255 CGNAT rejected", url: "http://100.127.255.255/", accepted: false },
  { label: "6.4 100.63.255.255 accepted", url: "http://100.63.255.255/", accepted: true },
  { label: "6.4 100.128.0.1 accepted", url: "http://100.128.0.1/", accepted: true },
  { label: "6.4 127.0.0.1 loopback rejected", url: "http://127.0.0.1/", accepted: false },
  {
    label: "6.4 127.255.255.254 loopback rejected",
    url: "http://127.255.255.254/",
    accepted: false,
  },
  { label: "6.4 126.255.255.255 accepted", url: "http://126.255.255.255/", accepted: true },
  { label: "6.4 128.0.0.1 accepted", url: "http://128.0.0.1/", accepted: true },
  { label: "6.4 169.254.0.1 link-local rejected", url: "http://169.254.0.1/", accepted: false },
  {
    label: "6.4 169.254.169.254 metadata rejected",
    url: "http://169.254.169.254/latest/meta-data/",
    accepted: false,
  },
  { label: "6.4 169.253.255.255 accepted", url: "http://169.253.255.255/", accepted: true },
  { label: "6.4 169.255.0.1 accepted", url: "http://169.255.0.1/", accepted: true },
  { label: "6.4 172.16.0.1 private rejected", url: "http://172.16.0.1/", accepted: false },
  { label: "6.4 172.31.255.255 private rejected", url: "http://172.31.255.255/", accepted: false },
  { label: "6.4 172.15.255.255 accepted", url: "http://172.15.255.255/", accepted: true },
  { label: "6.4 172.32.0.1 accepted", url: "http://172.32.0.1/", accepted: true },
  { label: "6.4 192.0.0.1 IETF protocol rejected", url: "http://192.0.0.1/", accepted: false },
  { label: "6.4 192.0.2.1 documentation rejected", url: "http://192.0.2.1/", accepted: false },
  { label: "6.4 192.88.99.1 reserved rejected", url: "http://192.88.99.1/", accepted: false },
  { label: "6.4 192.168.0.1 private rejected", url: "http://192.168.0.1/", accepted: false },
  {
    label: "6.4 192.168.255.255 private rejected",
    url: "http://192.168.255.255/",
    accepted: false,
  },
  { label: "6.4 192.167.255.255 accepted", url: "http://192.167.255.255/", accepted: true },
  { label: "6.4 192.169.0.1 accepted", url: "http://192.169.0.1/", accepted: true },
  { label: "6.4 198.18.0.1 benchmarking rejected", url: "http://198.18.0.1/", accepted: false },
  {
    label: "6.4 198.19.255.255 benchmarking rejected",
    url: "http://198.19.255.255/",
    accepted: false,
  },
  { label: "6.4 198.17.255.255 accepted", url: "http://198.17.255.255/", accepted: true },
  { label: "6.4 198.20.0.1 accepted", url: "http://198.20.0.1/", accepted: true },
  {
    label: "6.4 198.51.100.1 documentation rejected",
    url: "http://198.51.100.1/",
    accepted: false,
  },
  { label: "6.4 203.0.113.1 documentation rejected", url: "http://203.0.113.1/", accepted: false },
  { label: "6.4 224.0.0.1 multicast rejected", url: "http://224.0.0.1/", accepted: false },
  {
    label: "6.4 239.255.255.255 multicast rejected",
    url: "http://239.255.255.255/",
    accepted: false,
  },
  { label: "6.4 223.255.255.255 accepted", url: "http://223.255.255.255/", accepted: true },
  { label: "6.4 240.0.0.1 reserved rejected", url: "http://240.0.0.1/", accepted: false },
  {
    label: "6.4 255.255.255.254 reserved rejected",
    url: "http://255.255.255.254/",
    accepted: false,
  },
  {
    label: "6.4 255.255.255.255 broadcast rejected",
    url: "http://255.255.255.255/",
    accepted: false,
  },
  { label: "6.4 8.8.8.8 public accepted", url: "http://8.8.8.8/", accepted: true },

  // 6.4 IPv6 ranges
  { label: "6.4 [::] unspecified rejected", url: "http://[::]/", accepted: false },
  { label: "6.4 [::1] loopback rejected", url: "http://[::1]/", accepted: false },
  { label: "6.4 [fc00::1] ULA rejected", url: "http://[fc00::1]/", accepted: false },
  { label: "6.4 [fd12:3456::1] ULA rejected", url: "http://[fd12:3456::1]/", accepted: false },
  { label: "6.4 [fe80::1] link-local rejected", url: "http://[fe80::1]/", accepted: false },
  { label: "6.4 [febf::1] link-local rejected", url: "http://[febf::1]/", accepted: false },
  { label: "6.4 [fec0::1] outside fe80::/10 accepted", url: "http://[fec0::1]/", accepted: true },
  { label: "6.4 [ff02::1] multicast rejected", url: "http://[ff02::1]/", accepted: false },
  {
    label: "6.4 [2001:db8::1] documentation rejected",
    url: "http://[2001:db8::1]/",
    accepted: false,
  },
  { label: "6.4 [2001:db9::1] accepted", url: "http://[2001:db9::1]/", accepted: true },
  { label: "6.4 [64:ff9b::1] NAT64 rejected", url: "http://[64:ff9b::1]/", accepted: false },
  { label: "6.4 [100::1] discard-only rejected", url: "http://[100::1]/", accepted: false },
  {
    label: "6.4 [2606:4700::1111] public accepted",
    url: "http://[2606:4700::1111]/",
    accepted: true,
  },
  {
    label: "6.4 [2606:4700::1111] with path accepted",
    url: "https://[2606:4700::1111]/a?b=1",
    accepted: true,
  },

  // 6.4 IPv4-mapped IPv6
  {
    label: "6.4 [::ffff:127.0.0.1] mapped loopback rejected",
    url: "http://[::ffff:127.0.0.1]/",
    accepted: false,
  },
  {
    label: "6.4 [::ffff:7f00:1] mapped loopback hex rejected",
    url: "http://[::ffff:7f00:1]/",
    accepted: false,
  },
  {
    label: "6.4 [::ffff:10.0.0.1] mapped private rejected",
    url: "http://[::ffff:10.0.0.1]/",
    accepted: false,
  },
  {
    label: "6.4 [::ffff:169.254.169.254] mapped metadata rejected",
    url: "http://[::ffff:169.254.169.254]/",
    accepted: false,
  },
  {
    label: "6.4 [::ffff:8.8.8.8] mapped public accepted",
    url: "http://[::ffff:8.8.8.8]/",
    accepted: true,
  },

  // 6.5 IPv4 shorthand forms
  { label: "6.5 decimal 2130706433 rejected", url: "http://2130706433/", accepted: false },
  { label: "6.5 decimal public 134744072 rejected", url: "http://134744072/", accepted: false },
  { label: "6.5 octal 0177.0.0.1 rejected", url: "http://0177.0.0.1/", accepted: false },
  { label: "6.5 octal 010.8.8.8 rejected", url: "http://010.8.8.8/", accepted: false },
  { label: "6.5 hex 0x7f000001 rejected", url: "http://0x7f000001/", accepted: false },
  { label: "6.5 hex 0x7f.0.0.1 rejected", url: "http://0x7f.0.0.1/", accepted: false },
  { label: "6.5 short form 127.1 rejected", url: "http://127.1/", accepted: false },
  { label: "6.5 short form 8.134744 rejected", url: "http://8.134744/", accepted: false },
  { label: "6.5 canonical dotted decimal accepted", url: "http://8.8.4.4/", accepted: true },

  // 6.6 ports
  { label: "6.6 http default port 80 accepted", url: "http://example.com:80/", accepted: true },
  { label: "6.6 https default port 443 accepted", url: "https://example.com:443/", accepted: true },
  { label: "6.6 no port accepted", url: "https://example.com/", accepted: true },
  { label: "6.6 http port 8080 rejected", url: "http://example.com:8080/", accepted: false },
  { label: "6.6 http port 443 rejected", url: "http://example.com:443/", accepted: false },
  { label: "6.6 https port 8443 rejected", url: "https://example.com:8443/", accepted: false },
  { label: "6.6 https port 80 rejected", url: "https://example.com:80/", accepted: false },
  {
    label: "6.6 IPv6 non-default port rejected",
    url: "http://[2606:4700::1111]:8080/",
    accepted: false,
  },
];

describe("URL_Guard (Requirement 6)", () => {
  it.each(cases.map((c) => [c.label, c] as const))("%s", (_label, c) => {
    expect(isAcceptableExtractionUrl(c.url)).toBe(c.accepted);
  });

  it("covers at least one accepted and one rejected case per rule", () => {
    for (const rule of ["6.1", "6.2", "6.3", "6.4", "6.5", "6.6"]) {
      const ruleCases = cases.filter((c) => c.label.startsWith(`${rule} `));
      expect(ruleCases.some((c) => c.accepted)).toBe(true);
      expect(ruleCases.some((c) => !c.accepted)).toBe(true);
    }
  });

  it("makes its decision without network access (15.5)", () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error("URL_Guard must not perform network calls");
    }) as typeof fetch;
    try {
      expect(isAcceptableExtractionUrl("https://example.com/")).toBe(true);
      expect(isAcceptableExtractionUrl("http://127.0.0.1/")).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
