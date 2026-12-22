/**
 * Turkanime provider for Nuvio
 * turkanime.to - Turkce altyazili anime kaynagi
 *
 * Akis: TMDB bilgisi -> turkanime arama (/ara/oneri) -> anime sayfasi ->
 * bolum sayfasi -> embed kaynaklari -> desteklenen hostlardan dogrudan video.
 */
"use strict";

var BASE_URL = "https://turkanime.to";
var TMDB_API_KEY = "439c478a771f35c05022f9feabcca01c";
var UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
var DEFAULT_HEADERS = {
    "User-Agent": UA,
    "Accept": "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
    "Accept-Language": "tr-TR,tr;q=0.9,en;q=0.8"
};
var TIMEOUT_MS = 12000;

function timeoutSignal(ms) {
    try {
        if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
            return AbortSignal.timeout(ms || TIMEOUT_MS);
        }
    } catch (e) { }
    return undefined;
}

function fetchText(url, headers) {
    return fetch(url, {
        headers: Object.assign({}, DEFAULT_HEADERS, headers || {}),
        redirect: "follow",
        signal: timeoutSignal(TIMEOUT_MS)
    }).then(function (r) {
        if (!r.ok) throw new Error("HTTP " + r.status + " " + url);
        return r.text();
    });
}

function fetchJson(url, headers) {
    return fetchText(url, headers).then(function (t) { return JSON.parse(t); });
}

function pool(items, limit, fn) {
    var results = new Array(items.length);
    var next = 0;
    function worker() {
        if (next >= items.length) return Promise.resolve();
        var i = next++;
        return Promise.resolve(fn(items[i], i)).then(function (r) {
            results[i] = r;
            return worker();
        });
    }
    var workers = [];
    for (var w = 0; w < Math.min(limit, items.length); w++) workers.push(worker());
    return Promise.all(workers).then(function () { return results; });
}

// ---------- TMDB ----------
var tmdbCache = {};

function getTmdbInfo(tmdbId, mediaType) {
    var key = mediaType + ":" + tmdbId;
    if (tmdbCache[key]) return Promise.resolve(tmdbCache[key]);
    var type = mediaType === "movie" ? "movie" : "tv";
    var url = "https://api.themoviedb.org/3/" + type + "/" + tmdbId +
        "?api_key=" + TMDB_API_KEY + "&append_to_response=translations,external_ids&language=tr-TR";
    return fetchJson(url).then(function (d) {
        var trTitle = "";
        try {
            var translations = (d.translations && d.translations.translations) || [];
            var tr = translations.filter(function (t) { return t.iso_3166_1 === "TR" || t.iso_639_1 === "tr"; })[0];
            if (tr && tr.data) trTitle = tr.data.title || tr.data.name || "";
        } catch (e) { }
        var info = {
            title: d.name || d.title || "",
            originalTitle: d.original_name || d.original_title || "",
            turkishTitle: trTitle,
            year: String(d.first_air_date || d.release_date || "").slice(0, 4),
            imdbId: (d.external_ids && d.external_ids.imdb_id) || d.imdb_id || null
        };
        tmdbCache[key] = info;
        return info;
    }).catch(function () {
        return { title: "", originalTitle: "", turkishTitle: "", year: "", imdbId: null };
    });
}

// ---------- eslestirme ----------
var TR_MAP = { "ç": "c", "Ç": "c", "ğ": "g", "Ğ": "g", "ı": "i", "İ": "i", "ö": "o", "Ö": "o", "ş": "s", "Ş": "s", "ü": "u", "Ü": "u", "â": "a", "î": "i", "û": "u" };

function normalize(s) {
    return String(s || "").replace(/[çÇğĞıİöÖşŞüÜâîû]/g, function (c) { return TR_MAP[c] || c; })
        .toLowerCase().replace(/[^a-z0-9]/g, "");
}

function titleScore(candidateTitle, alt, queries) {
    var names = [normalize(candidateTitle), normalize(alt)].filter(function (n) { return n.length >= 3; });
    var best = 0;
    queries.forEach(function (q) {
        var nq = normalize(q);
        if (nq.length < 3) return;
        names.forEach(function (n) {
            if (n === nq) best = Math.max(best, 100);
            else if (n.indexOf(nq) === 0 || nq.indexOf(n) === 0) best = Math.max(best, 80);
            else if (n.indexOf(nq) !== -1 || nq.indexOf(n) !== -1) best = Math.max(best, 60);
        });
    });
    return best;
}

function searchAnime(query) {
    return fetchJson(BASE_URL + "/ara/oneri?q=" + encodeURIComponent(query), { "X-Requested-With": "XMLHttpRequest" })
        .then(function (d) { return (d && d.items) || []; })
        .catch(function () { return []; });
}

function findAnime(tmdb) {
    var queries = [tmdb.turkishTitle, tmdb.title, tmdb.originalTitle].filter(function (q) { return q; });
    if (!queries.length) return Promise.resolve(null);
    return searchAnime(queries[0]).then(function (items) {
        if (!items.length && queries[1]) return searchAnime(queries[1]);
        return items;
    }).then(function (items) {
        if (!items.length && queries[2]) return searchAnime(queries[2]);
        return items;
    }).then(function (items) {
        if (!items || !items.length) return null;
        var year = parseInt(tmdb.year, 10) || 0;
        var best = null, bestScore = 0;
        items.forEach(function (it) {
            var score = titleScore(it.title, it.alt, queries);
            if (!score) return;
            var y = parseInt(it.year, 10) || 0;
            if (year && y) {
                var diff = Math.abs(y - year);
                if (diff === 0) score += 25;
                else if (diff <= 1) score += 10;
                else if (diff > 3) score -= 20;
            }
            if (score > bestScore) { bestScore = score; best = it; }
        });
        return bestScore >= 60 ? best : null;
    });
}

// ---------- bolum ----------
function findEpisodeUrl(animeUrl, season, episode) {
    return fetchText(animeUrl).then(function (html) {
        var re = /href="(https:\/\/turkanime\.to\/video\/([^"]+?)-(\d+)-bolum\/)"/g;
        var seen = {};
        var eps = [];
        var m;
        while ((m = re.exec(html)) !== null) {
            var url = m[1], num = parseInt(m[3], 10);
            if (seen[url]) continue;
            seen[url] = true;
            eps.push({ url: url, num: num });
        }
        if (!eps.length) return null;
        var wanted = episode || 1;
        var exact = eps.filter(function (e) { return e.num === wanted; })[0];
        return exact ? exact.url : eps[0].url;
    });
}

// ---------- embed cozumleme ----------
function extractMp4UploadTarget(targetUrl, embedUrl) {
    return fetchText(targetUrl, { "Referer": embedUrl }).then(function (player) {
        var urls = [];
        var re = /(?:src|file|source)\s*[:=]\s*["'](https?:\/\/[^"']+?\.mp4[^"']*)["']/g;
        var m;
        while ((m = re.exec(player)) !== null) {
            if (!/\.mp4[a-z]/i.test(m[1])) urls.push(m[1]);
        }
        return urls.map(function (u, i) {
            return {
                name: "Turkanime - MP4Upload",
                title: "MP4Upload" + (urls.length > 1 ? " " + (i + 1) : ""),
                url: u,
                quality: "Auto",
                headers: { "Referer": "https://www.mp4upload.com/", "User-Agent": UA },
                provider: "turkanime",
                type: "mp4"
            };
        });
    }).catch(function () { return []; });
}

function extractMailRuTarget(playerUrl, embedUrl) {
    return fetchText(playerUrl, { "Referer": embedUrl }).then(function (player) {
        var mm = /metadataUrl"\s*:\s*"([^"]+)"/.exec(player);
        if (!mm) return [];
        var metaUrl = mm[1].indexOf("//") === 0 ? "https:" + mm[1] : mm[1];
        return fetchJson(metaUrl, { "Referer": playerUrl }).then(function (meta) {
            var videos = (meta && meta.videos) || [];
            return videos.map(function (v) {
                var u = String(v.url || "");
                if (u.indexOf("//") === 0) u = "https:" + u;
                if (!u) return null;
                return {
                    name: "Turkanime - Mail.ru",
                    title: "Mail.ru " + (v.key || ""),
                    url: u,
                    quality: v.key || "Auto",
                    headers: { "Referer": "https://my.mail.ru/", "User-Agent": UA },
                    provider: "turkanime",
                    type: "mp4"
                };
            }).filter(Boolean);
        });
    }).catch(function () { return []; });
}

function extractSendVidTarget(targetUrl, embedUrl) {
    return fetchText(targetUrl, { "Referer": embedUrl }).then(function (html) {
        var urls = [];
        var re = /https?:\/\/[^"'\s<>]+?\.mp4(?:\?[^"'\s<>]*)?/g;
        var m;
        while ((m = re.exec(html)) !== null) {
            if (!/\.mp4[a-z]/i.test(m[0])) urls.push(m[0]);
        }
        return urls.map(function (u) {
            return {
                name: "Turkanime - SendVid",
                title: "SendVid",
                url: u,
                quality: "Auto",
                headers: { "Referer": "https://sendvid.com/", "User-Agent": UA },
                provider: "turkanime",
                type: "mp4"
            };
        });
    }).catch(function () { return []; });
}

function detectEmbed(embedUrl) {
    return fetchText(embedUrl).then(function (html) {
        var iframe = /<iframe[^>]+src="([^"]+)"/.exec(html);
        var target = iframe ? iframe[1].replace(/&amp;/g, "&") : "";
        var m = /^https?:\/\/([^\/]+)/.exec(target);
        return { embed: embedUrl, target: target, host: m ? m[1].toLowerCase() : "" };
    }).catch(function () {
        return { embed: embedUrl, target: "", host: "" };
    });
}

function isSupported(host) {
    return host.indexOf("mail.ru") !== -1 || host.indexOf("mp4upload") !== -1 || host.indexOf("sendvid") !== -1;
}

function extractSupported(info) {
    if (info.host.indexOf("mail.ru") !== -1) return extractMailRuTarget(info.target, info.embed);
    if (info.host.indexOf("mp4upload") !== -1) return extractMp4UploadTarget(info.target, info.embed);
    if (info.host.indexOf("sendvid") !== -1) return extractSendVidTarget(info.target, info.embed);
    return Promise.resolve([]);
}

function dedupe(streams) {
    var seen = {};
    return streams.filter(function (s) {
        if (!s || !s.url || seen[s.url]) return false;
        seen[s.url] = true;
        return true;
    });
}

function trySourcesSequentially(sources, index, streams) {
    if (index >= sources.length || streams.length >= 3) return Promise.resolve(streams);
    return detectEmbed(sources[index].url).then(function (info) {
        if (!isSupported(info.host)) return trySourcesSequentially(sources, index + 1, streams);
        return extractSupported(info).then(function (got) {
            var next = dedupe(streams.concat(got));
            if (next.length >= 2) return next;
            return trySourcesSequentially(sources, index + 1, next);
        });
    });
}

function getEmbedSources(episodeUrl) {
    return fetchText(episodeUrl, { "Referer": BASE_URL + "/" }).then(function (html) {
        var out = [];
        var re = /data-source="([^"]+)"[^>]*data-kaynak-id="(\d+)"/g;
        var m;
        while ((m = re.exec(html)) !== null) {
            out.push({ url: m[1].replace(/&amp;/g, "&"), id: m[2] });
        }
        return out;
    });
}

// ---------- ana giris ----------
function getStreams(tmdbId, mediaType, season, episode) {
    console.log("[Turkanime] getStreams tmdb=" + tmdbId + " type=" + mediaType + " S" + season + "E" + episode);
    return getTmdbInfo(tmdbId, mediaType).then(function (tmdb) {
        if (!tmdb.title && !tmdb.originalTitle) return [];
        return findAnime(tmdb).then(function (anime) {
            if (!anime) {
                console.log("[Turkanime] eslesme yok: " + tmdb.title);
                return [];
            }
            console.log("[Turkanime] eslesti: " + anime.title + " -> " + anime.url);
            return findEpisodeUrl(anime.url, season, episode).then(function (epUrl) {
                if (!epUrl) return [];
                console.log("[Turkanime] bolum: " + epUrl);
                return getEmbedSources(epUrl).then(function (sources) {
                    if (!sources.length) return [];
                    return trySourcesSequentially(sources, 0, []);
                });
            });
        });
    }).catch(function (e) {
        console.error("[Turkanime] hata: " + (e && e.message ? e.message : e));
        return [];
    });
}

module.exports = { getStreams: getStreams };
