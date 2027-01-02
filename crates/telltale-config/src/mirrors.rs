//! REQ: FLT-020 (ADR-337) — the addresses a URL list has besides its `url`: the `mirrors` the
//! operator wrote, or, without that key, the built-in table's (`presets/list-mirrors.toml`) for a
//! list whose author publishes it in more than one place. Each address is the author's primary one or
//! a mirror, which is what the Lists page says about the copy in use.

use std::borrow::Cow;
use std::net::Ipv6Addr;
use std::sync::LazyLock;

use serde::Deserialize;

use crate::{Config, FilterList, ListKind};

/// The built-in table, as compiled in.
const BUILT_IN: &str = include_str!("../../../presets/list-mirrors.toml");

/// What an address is to the list's author.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Origin {
    /// Where the author publishes first; also any address the table and `mirrors` say nothing about.
    #[default]
    Primary,
    Mirror,
}

impl Origin {
    /// `primary` or `mirror`, as the API, the metrics and the log say it.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Primary => "primary",
            Self::Mirror => "mirror",
        }
    }
}

/// An address tried when `url` fails.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fallback {
    pub url: String,
    pub origin: Origin,
    /// From the built-in table: its copy may hold only plain block rules.
    pub built_in: bool,
}

/// A URL list's addresses, besides `url` itself.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ListAddresses {
    /// What the configured `url` is.
    pub url_origin: Origin,
    /// Tried in this order when `url` fails; empty for most lists.
    pub fallbacks: Vec<Fallback>,
    /// Every address the table knows this list at, `url` included; empty for a `url` it doesn't
    /// know. Whether or not any of them may be fetched, they are the same list.
    pub known: Vec<String>,
}

impl ListAddresses {
    /// REQ: FLT-020 — whether `address` is another address of the list at `url`.
    #[must_use]
    pub fn same_list(&self, address: &str) -> bool {
        let address = lower_origin(address);
        self.known.iter().any(|a| *a == address)
    }

    /// What `address` (the `url`, or one a copy came from) is.
    #[must_use]
    pub fn origin_of(&self, url: &str, address: &str, table: &MirrorTable) -> Origin {
        if address == url {
            return self.url_origin;
        }
        self.fallbacks
            .iter()
            .find(|f| f.url == address)
            .map_or_else(
                // An address that is gone from the list since it supplied the copy.
                || table.classify(address).map_or(Origin::Mirror, |m| m.origin),
                |f| f.origin,
            )
    }
}

/// `address` with its scheme, host and port in lower case (they mean the same in any case, RFC
/// 3986) and the rest as written.
fn lower_origin(address: &str) -> Cow<'_, str> {
    let Some(at) = address.find("://") else {
        return Cow::Borrowed(address);
    };
    let end = address[at + 3..]
        .find(['/', '?', '#'])
        .map_or(address.len(), |i| at + 3 + i);
    let (origin, rest) = address.split_at(end);
    if origin.bytes().any(|b| b.is_ascii_uppercase()) {
        Cow::Owned(format!("{}{rest}", origin.to_ascii_lowercase()))
    } else {
        Cow::Borrowed(address)
    }
}

/// Whether the part of an `https://` address between the `//` and the path names a host, with an
/// optional port, that a download could connect to.
fn usable_authority(authority: &str) -> bool {
    let port =
        |p: &str| p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok_and(|p| p > 0);
    if let Some(v6) = authority.strip_prefix('[') {
        return v6.split_once(']').is_some_and(|(host, after)| {
            host.parse::<Ipv6Addr>().is_ok()
                && (after.is_empty() || after.strip_prefix(':').is_some_and(port))
        });
    }
    let (host, after) = match authority.split_once(':') {
        Some((host, p)) => (host, Some(p)),
        None => (authority, None),
    };
    !host.is_empty()
        && !host.starts_with(['.', '-'])
        && !host.ends_with('-')
        && !host.contains("..")
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        && after.is_none_or(port)
}

/// The most mirrors a list may have.
const MAX_LIST_MIRRORS: usize = 4;

/// REQ: FLT-020 — why `list`'s own `mirrors` can't be taken, each with the mirror's place (`None`:
/// the whole key): what the loader refuses, and the pre-save check of a draft list. The words
/// name no address.
#[must_use]
pub fn mirror_errors(list: &FilterList) -> Vec<(Option<usize>, String)> {
    let Some(mirrors) = list.mirrors.as_deref() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if list.url.is_none() {
        out.push((None, "set `mirrors` only on a list with a `url`".to_owned()));
    }
    // Nothing else is said of a list that is too long: no address of it is looked at, however
    // many there are.
    if mirrors.len() > MAX_LIST_MIRRORS {
        out.push((None, format!("at most {MAX_LIST_MIRRORS} mirrors")));
        return out;
    }
    let mut seen = std::collections::HashSet::new();
    for (i, m) in mirrors.iter().enumerate() {
        let m = m.as_str();
        let mut no = |why: &str| out.push((Some(i), why.to_owned()));
        let host_and_path = m.strip_prefix("https://").unwrap_or_default();
        let authority = host_and_path
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default();
        if authority.is_empty() || m.chars().any(|c| c.is_whitespace() || c.is_control()) {
            no("must be an `https://` address");
        } else if authority.contains('@') || m.contains(['?', '#']) {
            no("a mirror's address can't hold a user name, a password, a query or a fragment");
        }
        if list.url.as_deref() == Some(m) {
            no("is the list's `url`");
        }
        if !seen.insert(m) {
            no("is listed twice");
        }
    }
    out
}

/// REQ: FLT-020, API-002 — what is wrong with a list's `mirrors` besides what the loader refuses:
/// an address that names no host to connect to, or the same address as `url` or an earlier mirror
/// in another spelling. `(its place, why)`, without its text. A configuration that holds one still
/// loads, with a warning: an earlier version took it. A write that adds one is refused.
#[must_use]
pub fn mirror_problems(list: &FilterList) -> Vec<(usize, &'static str)> {
    let mirrors = list.mirrors.as_deref().unwrap_or_default();
    let mut out = Vec::new();
    // Each is compared with every earlier one: a list that is too long to be taken
    // ([`mirror_errors`]) isn't looked at.
    if mirrors.len() > MAX_LIST_MIRRORS {
        return out;
    }
    for (i, m) in mirrors.iter().enumerate() {
        let m = m.as_str();
        // Anything else that is wrong with it is an error of the loader's.
        let Some(rest) = m.strip_prefix("https://") else {
            continue;
        };
        let authority = rest.split(['/', '?', '#']).next().unwrap_or(rest);
        if authority.is_empty() || authority.contains('@') {
            continue;
        }
        let same = |other: &str| other != m && lower_origin(other) == lower_origin(m);
        if !usable_authority(authority) {
            out.push((
                i,
                "names no usable host and port (a host name outside ASCII is written in its `xn--` form)",
            ));
        } else if list.url.as_deref().is_some_and(same) {
            out.push((i, "is the list's `url` in another spelling"));
        } else if mirrors[..i].iter().any(|earlier| same(earlier.as_str())) {
            out.push((i, "is listed twice, in another spelling"));
        }
    }
    out
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Family {
    #[allow(dead_code)] // names the family in the data file
    name: String,
    primary: Vec<String>,
    mirrors: Vec<String>,
}

/// Lists published at more than one address.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct MirrorTable {
    family: Vec<Family>,
}

/// Where an address falls in the table.
#[derive(Debug, Clone, Copy)]
struct Found<'a> {
    family: usize,
    origin: Origin,
    /// Which of the family's mirrors.
    mirror: Option<usize>,
    /// The path below the prefix: the same at every address of the family.
    path: &'a str,
}

impl MirrorTable {
    /// The table this binary was built with. A data file that doesn't parse (the tests refuse one)
    /// means no built-in mirrors, never a failure to start.
    #[must_use]
    pub fn built_in() -> &'static Self {
        static TABLE: LazyLock<MirrorTable> =
            LazyLock::new(|| MirrorTable::parse(BUILT_IN).unwrap_or_default());
        &TABLE
    }

    /// Parses a table in the data file's format.
    ///
    /// # Errors
    /// Why the text isn't such a table.
    pub fn parse(text: &str) -> Result<Self, String> {
        toml::from_str(text).map_err(|e| e.to_string())
    }

    /// Every prefix, family by family (tests of the data file).
    #[must_use]
    pub fn prefixes(&self) -> Vec<&str> {
        self.family
            .iter()
            .flat_map(|f| f.primary.iter().chain(&f.mirrors))
            .map(String::as_str)
            .collect()
    }

    /// An address matches by exact prefix (its scheme and host in any case), with a path left
    /// over; one with a query, a fragment or a `..` segment matches nothing (a prefix already rules
    /// out a user name).
    fn classify<'a>(&self, url: &'a str) -> Option<Found<'a>> {
        if url.contains(['?', '#']) {
            return None;
        }
        let lower = lower_origin(url);
        let climbs = |path: &str| {
            path.split('/')
                .any(|s| s.to_ascii_lowercase().replace("%2e", ".") == "..")
        };
        let rest = |prefix: &String| {
            let path = lower
                .strip_prefix(prefix.as_str())
                .filter(|p| !p.is_empty() && !p.ends_with('/') && !climbs(p))?;
            // Lower case is the same length, and the path was not changed.
            url.get(url.len() - path.len()..)
        };
        for (family, f) in self.family.iter().enumerate() {
            let primary = f.primary.iter().find_map(|p| Some((None, rest(p)?)));
            let mirror = || {
                f.mirrors
                    .iter()
                    .enumerate()
                    .find_map(|(i, p)| Some((Some(i), rest(p)?)))
            };
            if let Some((mirror, path)) = primary.or_else(mirror) {
                return Some(Found {
                    family,
                    origin: if mirror.is_some() {
                        Origin::Mirror
                    } else {
                        Origin::Primary
                    },
                    mirror,
                    path,
                });
            }
        }
        None
    }

    /// REQ: FLT-020 — the addresses of a list at `url`. `mirrors`: the list's own key, which, when
    /// present, is all there is (`[]`: none). Without it, and with `known` (`[filter]
    /// known_mirrors`), a block list in the table gets its family's other addresses: the author's
    /// mirrors, then, for a list configured on a mirror, the primary one.
    #[must_use]
    pub fn addresses(
        &self,
        url: &str,
        kind: ListKind,
        mirrors: Option<&[&str]>,
        known: bool,
    ) -> ListAddresses {
        let found = self.classify(url);
        let url_origin = found.map_or(Origin::Primary, |f| f.origin);
        let mut fallbacks: Vec<Fallback> = Vec::new();
        if let Some(own) = mirrors {
            for m in own {
                if *m != url && !fallbacks.iter().any(|f| f.url == *m) {
                    fallbacks.push(Fallback {
                        url: (*m).to_owned(),
                        origin: self.classify(m).map_or(Origin::Mirror, |f| f.origin),
                        built_in: false,
                    });
                }
            }
        } else if known
            && kind == ListKind::Block
            && let Some(found) = found
            && let Some(family) = self.family.get(found.family)
        {
            let at = |prefix: &str, origin| Fallback {
                url: format!("{prefix}{}", found.path),
                origin,
                built_in: true,
            };
            fallbacks.extend(
                family
                    .mirrors
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| found.mirror != Some(*i))
                    .map(|(_, p)| at(p, Origin::Mirror)),
            );
            if found.origin == Origin::Mirror
                && let Some(p) = family.primary.first()
            {
                fallbacks.push(at(p, Origin::Primary));
            }
        }
        let every = found
            .and_then(|found| Some((self.family.get(found.family)?, found.path)))
            .map_or_else(Vec::new, |(family, path)| {
                family
                    .primary
                    .iter()
                    .chain(&family.mirrors)
                    .map(|prefix| format!("{prefix}{path}"))
                    .collect()
            });
        ListAddresses {
            url_origin,
            fallbacks,
            known: every,
        }
    }

    /// [`MirrorTable::addresses`] of a configured list; none for a list without a `url`.
    #[must_use]
    pub fn of_list(&self, cfg: &Config, list: &FilterList) -> ListAddresses {
        let Some(url) = &list.url else {
            return ListAddresses::default();
        };
        let own: Option<Vec<&str>> = list
            .mirrors
            .as_ref()
            .map(|m| m.iter().map(crate::SafeString::as_str).collect());
        self.addresses(url, list.kind, own.as_deref(), cfg.filter.known_mirrors)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GITHUB: &str = "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/";
    const GITLAB: &str = "https://gitlab.com/hagezi/mirror/-/raw/main/dns-blocklists/";
    const CODEBERG: &str = "https://codeberg.org/hagezi/mirror2/raw/branch/main/dns-blocklists/";

    fn of(url: &str) -> ListAddresses {
        MirrorTable::built_in().addresses(url, ListKind::Block, None, true)
    }

    fn urls(a: &ListAddresses) -> Vec<(String, Origin)> {
        a.fallbacks
            .iter()
            .map(|f| (f.url.clone(), f.origin))
            .collect()
    }

    /// REQ: FLT-020 — the data file parses; it holds only https prefixes that end in `/`, on the
    /// author's accounts.
    #[test]
    fn flt_020_the_built_in_table_holds_only_https_prefixes_of_the_author_s_accounts() {
        let t = MirrorTable::parse(BUILT_IN).unwrap();
        assert_ne!(t.prefixes().len(), 0);
        for p in t.prefixes() {
            assert!(p.starts_with("https://") && p.ends_with('/'), "{p}");
            assert!(p.contains("/hagezi/"), "{p}");
            assert_eq!(
                lower_origin(p),
                p,
                "a prefix's host is written in lower case"
            );
            assert!(!p.contains(['?', '#', '@']) || p.contains("@latest") || p.contains("@main"));
        }
        for m in &t.family[0].mirrors {
            assert!(
                m.starts_with("https://gitlab.com/hagezi/")
                    || m.starts_with("https://codeberg.org/hagezi/"),
                "{m}"
            );
        }
    }

    /// REQ: FLT-020 — every address of the family is recognised and gets the others, the
    /// configured one left out: the mirrors first, the primary one last.
    #[test]
    fn flt_020_each_address_of_a_family_gets_the_others() {
        let file = "adblock/pro.txt";
        let a = of(&format!("{GITHUB}{file}"));
        assert_eq!(a.url_origin, Origin::Primary);
        assert_eq!(
            urls(&a),
            [
                (format!("{GITLAB}{file}"), Origin::Mirror),
                (format!("{CODEBERG}{file}"), Origin::Mirror),
            ]
        );
        let a = of(&format!("{GITLAB}{file}"));
        assert_eq!(a.url_origin, Origin::Mirror);
        assert_eq!(
            urls(&a),
            [
                (format!("{CODEBERG}{file}"), Origin::Mirror),
                (format!("{GITHUB}{file}"), Origin::Primary),
            ]
        );
        let a = of(&format!("{CODEBERG}{file}"));
        assert_eq!(
            urls(&a),
            [
                (format!("{GITLAB}{file}"), Origin::Mirror),
                (format!("{GITHUB}{file}"), Origin::Primary),
            ]
        );
        assert!(a.fallbacks.iter().all(|f| f.built_in));
        for spelling in [
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/refs/heads/main/",
            "https://github.com/hagezi/dns-blocklists/raw/main/",
            "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@latest/",
            "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists@main/",
            "https://cdn.jsdelivr.net/gh/hagezi/dns-blocklists/",
            "https://fastly.jsdelivr.net/gh/hagezi/dns-blocklists@latest/",
            "https://gcore.jsdelivr.net/gh/hagezi/dns-blocklists/",
        ] {
            let a = of(&format!("{spelling}{file}"));
            assert_eq!(a.url_origin, Origin::Primary, "{spelling}");
            assert_eq!(a.fallbacks.len(), 2, "{spelling}");
            assert_eq!(a.fallbacks[0].url, format!("{GITLAB}{file}"), "{spelling}");
        }
    }

    /// REQ: FLT-020 — nothing that only looks like a family's address, no allow list, and
    /// nothing with the table off.
    #[test]
    fn flt_020_look_alikes_allow_lists_and_the_off_switch_get_nothing() {
        let t = MirrorTable::built_in();
        for url in [
            "https://raw.githubusercontent.com.example/hagezi/dns-blocklists/main/adblock/pro.txt",
            "https://user@raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt?x=1",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt#a",
            "http://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/pro.txt",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/dev/adblock/pro.txt",
            "https://example.org/hosts.txt",
        ] {
            assert_eq!(of(url), ListAddresses::default(), "{url}");
        }
        let url = format!("{GITHUB}adblock/pro.txt");
        assert_eq!(t.addresses(&url, ListKind::Allow, None, true).fallbacks, []);
        assert_eq!(
            t.addresses(&url, ListKind::Block, None, false).fallbacks,
            []
        );
        assert_eq!(
            t.addresses(&url, ListKind::Block, Some(&[]), true)
                .fallbacks,
            []
        );
        // With the table off, an address is still known for what it is.
        let off = t.addresses(
            &format!("{GITLAB}adblock/pro.txt"),
            ListKind::Block,
            None,
            false,
        );
        assert_eq!(off.url_origin, Origin::Mirror);
    }

    /// REQ: FLT-020 — the operator's `mirrors` take the table's place, for any list, with the
    /// table on or off; `url` and repeats are left out.
    #[test]
    fn flt_020_configured_mirrors_replace_the_table() {
        let t = MirrorTable::built_in();
        let url = format!("{GITLAB}adblock/pro.txt");
        let github = format!("{GITHUB}adblock/pro.txt");
        let own = [
            "https://mirror.example/pro.txt",
            url.as_str(),
            github.as_str(),
            "https://mirror.example/pro.txt",
        ];
        for kind in [ListKind::Block, ListKind::Allow] {
            let a = t.addresses(&url, kind, Some(&own), false);
            assert_eq!(
                urls(&a),
                [
                    ("https://mirror.example/pro.txt".to_owned(), Origin::Mirror),
                    (github.clone(), Origin::Primary),
                ]
            );
            assert!(a.fallbacks.iter().all(|f| !f.built_in));
            assert_eq!(a.origin_of(&url, &url, t), Origin::Mirror);
            assert_eq!(a.origin_of(&url, &github, t), Origin::Primary);
            assert_eq!(
                a.origin_of(&url, "https://gone.example/l.txt", t),
                Origin::Mirror
            );
        }
    }

    /// REQ: FLT-020 — another table than the built-in one (tests).
    #[test]
    fn flt_020_a_table_can_be_given() {
        let t = MirrorTable::parse(
            "[[family]]\nname = \"t\"\nprimary = [\"https://a.test/x/\"]\nmirrors = [\"https://b.test/y/\"]\n",
        )
        .unwrap();
        let a = t.addresses("https://a.test/x/l.txt", ListKind::Block, None, true);
        assert_eq!(
            urls(&a),
            [("https://b.test/y/l.txt".to_owned(), Origin::Mirror)]
        );
        assert!(MirrorTable::parse("family = 1").is_err());
    }

    fn errors(toml: &str) -> String {
        match crate::Loader::new().toml_str("t", toml).load() {
            Ok(_) => String::new(),
            Err(e) => e
                .iter()
                .map(ToString::to_string)
                .collect::<Vec<_>>()
                .join("\n"),
        }
    }

    /// REQ: FLT-020 — `mirrors`: beside a `url`, at most four, `https`, each once, nothing secret
    /// in them; a message never repeats the address.
    #[test]
    fn flt_020_mirrors_are_validated() {
        let list = |mirrors: &str| {
            errors(&format!(
                "[[list]]\nname = \"l\"\nurl = \"https://a.example/l.txt\"\nmirrors = {mirrors}\n"
            ))
        };
        assert_eq!(list("[]"), "");
        assert_eq!(
            list("[\"https://b.example/l.txt\", \"https://c.example:8443/l.txt\"]"),
            ""
        );
        for (bad, why) in [
            ("[\"http://b.example/sekrit\"]", "https://"),
            ("[\"b.example/sekrit\"]", "https://"),
            ("[\"https:///sekrit\"]", "https://"),
            ("[\"https://u:p@b.example/sekrit\"]", "password"),
            ("[\"https://b.example/sekrit?k=1\"]", "query"),
            ("[\"https://b.example/sekrit#k\"]", "fragment"),
            ("[\"https://a.example/l.txt\"]", "is the list's `url`"),
            (
                "[\"https://b.example/sekrit\", \"https://b.example/sekrit\"]",
                "twice",
            ),
            (
                "[\"https://b.example/1\", \"https://b.example/2\", \"https://b.example/3\", \"https://b.example/4\", \"https://b.example/5\"]",
                "at most 4",
            ),
        ] {
            let e = list(bad);
            assert!(e.contains(why) && e.contains("list"), "{bad}: {e}");
            assert!(!e.contains("sekrit"), "{e}");
        }
        let e = errors(
            "[[list]]\nname = \"l\"\nrules = [\"a.example\"]\nmirrors = [\"https://b.example/l\"]\n",
        );
        assert!(e.contains("only on a list with a `url`"), "{e}");
    }

    /// REQ: FLT-020 — the scheme and host of an address are matched whatever their case, the path
    /// as written; a path that climbs (`..`) is no address of a family.
    #[test]
    fn flt_020_classify_case_insensitive_host_and_rejects_dotdot() {
        let mixed = "https://Raw.GitHubUserContent.com/hagezi/dns-blocklists/main/adblock/Pro.txt";
        let a = of(mixed);
        assert_eq!(a.url_origin, Origin::Primary);
        assert_eq!(
            urls(&a),
            [
                (format!("{GITLAB}adblock/Pro.txt"), Origin::Mirror),
                (format!("{CODEBERG}adblock/Pro.txt"), Origin::Mirror),
            ]
        );
        assert!(a.same_list(mixed));
        assert!(of(&format!("{GITHUB}adblock/Pro.txt")).same_list(mixed));
        for url in [
            "https://raw.githubusercontent.com/HaGeZi/dns-blocklists/main/adblock/pro.txt",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/../../x/lists.txt",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/adblock/..",
            "https://raw.githubusercontent.com/hagezi/dns-blocklists/main/%2E%2e/x.txt",
        ] {
            assert_eq!(of(url), ListAddresses::default(), "{url}");
        }
        assert_eq!(of(&format!("{GITHUB}adblock/..pro.txt")).fallbacks.len(), 2);
    }

    /// REQ: FLT-020, OPS-005 — a mirror that could never be fetched, or is the same address in
    /// another spelling, is refused when written ([`mirror_problems`]); a configuration that
    /// already has one, from a file or from the cluster, still loads, with a warning.
    #[test]
    fn flt_020_malformed_and_case_duplicate_mirror_urls_refused() {
        let url = "https://a.example/l.txt";
        let load = |mirrors: &str| {
            crate::Loader::new()
                .toml_str(
                    "t",
                    format!("[[list]]\nname = \"l\"\nurl = \"{url}\"\nmirrors = {mirrors}\n"),
                )
                .load()
                .unwrap_or_else(|e| panic!("{mirrors} doesn't load: {e:?}"))
        };
        for bad in [
            "https://:443/sekrit",
            "https://[::1/sekrit",
            "https://[]/sekrit",
            "https://[nonsense]/sekrit",
            "https://::1/sekrit",
            r"https://b.example\evil/sekrit",
            "https://b.example:0/sekrit",
            "https://b.example:99999/sekrit",
            "https://b.example:x/sekrit",
            "https://.b.example/sekrit",
            "https://-b.example/sekrit",
            "https://b..example/sekrit",
            "https://b%41.example/sekrit",
            "https://A.EXAMPLE/l.txt",
        ] {
            let loaded = load(&format!("['{bad}']"));
            let said = loaded.warnings.join("\n");
            assert!(said.contains("list[0].mirrors[0]"), "{bad}: {said}");
            assert!(!said.contains("sekrit"), "{said}");
            assert_eq!(mirror_problems(&loaded.config.list[0]).len(), 1, "{bad}");
            // What a replica or a node with saved settings runs through.
            assert!(crate::validate_config(&loaded.config).is_ok(), "{bad}");
            let shared = crate::shared::shared_part(&loaded.config);
            let own = crate::Loader::new().load().unwrap().config;
            assert!(crate::shared::with_shared(&own, &shared).is_ok(), "{bad}");
        }
        let twice = load("['https://b.example/x', 'https://B.Example/x']");
        assert!(
            twice.warnings.join("\n").contains("list[0].mirrors[1]"),
            "{:?}",
            twice.warnings
        );
        for good in [
            "['https://b.example/l.txt', 'https://a.example/L.txt']",
            "['https://b_2.example:8443/x', 'https://b.example./x']",
            "['https://[2001:db8::1]/x', 'https://[2001:db8::1]:8443/x']",
            "['https://192.0.2.1/x', 'https://B.EXAMPLE']",
        ] {
            let loaded = load(good);
            assert!(mirror_problems(&loaded.config.list[0]).is_empty(), "{good}");
            assert!(
                !loaded.warnings.iter().any(|w| w.contains("mirrors")),
                "{good}: {:?}",
                loaded.warnings
            );
        }
    }

    /// REQ: FLT-020 — a very long `mirrors` is refused by its length alone: no address of it is
    /// looked at or compared with another, for a file, a write or a draft.
    #[test]
    fn flt_020_an_oversized_mirror_list_is_refused_before_any_address_is_looked_at() {
        let mut mirrors: Vec<String> = (0..20_000)
            .map(|i| format!("'https://a.example/{i}'"))
            .collect();
        // Each of these would be named if an address were looked at.
        mirrors.push("'http://a.example/plain'".into());
        mirrors.push("'https://b..example/x'".into());
        let toml = format!(
            "[[list]]\nname = \"l\"\nurl = \"https://a.example/l.txt\"\nmirrors = [{}]\n",
            mirrors.join(",")
        );
        let started = std::time::Instant::now();
        let refused = crate::Loader::new()
            .toml_str("t", toml)
            .load()
            .expect_err("more than 4 mirrors don't load");
        let said = format!("{refused:?}");
        assert!(said.contains("at most 4 mirrors"), "{said}");
        assert!(!said.contains("mirrors["), "no address was looked at");
        assert!(
            started.elapsed() < std::time::Duration::from_secs(10),
            "{:?}",
            started.elapsed()
        );
    }

    /// REQ: FLT-020 — the new keys are not written at their defaults, so a file or a shared
    /// configuration that doesn't use them reads the same in an earlier version.
    #[test]
    fn flt_020_nothing_is_written_at_the_defaults() {
        let load = |t: &str| crate::Loader::new().toml_str("t", t).load().unwrap().config;
        let c = load("[[list]]\nname = \"l\"\nurl = \"https://a.example/l.txt\"\n");
        let v = serde_json::to_value(&c).unwrap();
        assert!(v["filter"].get("known_mirrors").is_none());
        assert!(v["list"][0].get("mirrors").is_none());
        let c = load(
            "[filter]\nknown_mirrors = false\n[[list]]\nname = \"l\"\nurl = \"https://a.example/l.txt\"\nmirrors = []\n",
        );
        let v = serde_json::to_value(&c).unwrap();
        assert_eq!(v["filter"]["known_mirrors"], false);
        assert_eq!(v["list"][0]["mirrors"], serde_json::json!([]));
    }
}
