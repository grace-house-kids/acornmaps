'use strict';
// AcornMaps' terms of use and privacy note: the one copy of the text. The app shows it (first run: scroll to the end,
// I agree, confirm; Options › Terms of use / Privacy: read again); build.py writes store/TERMS.md and PRIVACY.md from it
// for the website. Bump VERSION for any material change: everyone must accept again before using AcornMaps.
//
// Drafted 2026-12-10 from a researched review (US case law on assent, navigation-app liability, disclaimers, privacy
// law, KaiOS/KaiAds rules, ODbL), with the developer's choices: liability cap US$1, users 18 or older, no arbitration,
// no indemnity, not open source. Plain-English, not legal advice. [BRACKETS] must be filled before release (build.py
// lists any that are left).

(function (exports) {
  const VERSION = '1';
  const DATE = '[EFFECTIVE DATE]';
  const WHO = '[LEGAL NAME], who publishes AcornMaps as Acorn Apps';
  const EMAIL = '[CONTACT EMAIL]';
  const TERMS_URL = '[TERMS URL]';

  /** Shown first on the I agree screen, before the full text. */
  const SUMMARY = 'This is a legal agreement between you and Acorn Apps. In short: AcornMaps is a guide only and you use ' +
    'it at your own risk. Maps, speed limits and your location can be wrong, especially in school and work zones. Road ' +
    'signs and the law come first; don\'t ' +
    'handle the phone while driving. It is not for emergencies, trucks or RVs, and only for people 18 or older. It comes ' +
    'with no warranty, and our liability is limited. It is free and shows a KaiAds ad on some launches. The full terms ' +
    'and the privacy note follow.';

  /** Pinned above the softkeys on the I agree screen, always visible with the button. */
  const ADVISAL = `By pressing I agree, you agree to these Terms of Use (version ${VERSION}) and confirm you are 18 or older.`;

  const TERMS = [
    ['Terms of use: please read', `AcornMaps terms of use. Version ${VERSION}, effective ${DATE}.\n\nThese terms are a legal ` +
      `agreement between you and ${WHO} ("we", "us"). You accept them by pressing I agree. If you don't accept them, don't ` +
      'use AcornMaps. The AcornMaps privacy note explains how information is handled.'],
    ['Who can use AcornMaps', 'You must be 18 or older to use AcornMaps. If you let someone else use AcornMaps on your ' +
      'phone, make sure they are 18 or older and have read these terms first (Options › Terms of use).'],
    ['Use at your own risk', 'LICENSEE USE OF THIS REAL TIME ROUTE GUIDANCE APPLICATION IS AT LICENSEE SOLE RISK. ' +
      'LOCATION DATA MAY NOT BE ACCURATE.\n\n("Licensee" means you.) AcornMaps is only an aid for basic navigation and ' +
      'trip planning. It does not replace your own judgement, what you see on the road, or posted signs. You are always ' +
      'responsible for how you drive or travel. Don\'t use AcornMaps:\n' +
      '- in an emergency (call 911), or where a mistake could cause death, injury or damage;\n' +
      '- for trucks, buses, RVs, trailers, oversize loads or hazardous materials (routes ignore height, weight, size, ' +
      'cargo and truck rules);\n' +
      '- for dispatch or fleet management, or to control a vehicle;\n' +
      '- for aircraft, boats or off-road travel.'],
    ['Drive safely and legally', 'Posted signs, signals, police directions and traffic laws always come first. If a ' +
      'direction is illegal, unsafe or doesn\'t match the road, don\'t follow it. Set your destination before you move, ' +
      'or have a passenger do it. While the vehicle is moving, don\'t look at the screen for more than a glance and don\'t ' +
      'press keys; pull over somewhere safe first. Obey the phone-use laws where you drive. Some places require a mount ' +
      'or ban handheld use entirely. The speed-limit sign on the map is only a guide: always follow the posted limit, ' +
      'including school-zone and work-zone limits.'],
    ['Maps and directions can be wrong', 'Map data comes mainly from OpenStreetMap, plus U.S. Census Bureau and state ' +
      'transportation department data. We can\'t check every road and don\'t promise the data is right or up to date. ' +
      'Roads, closures, bridges, turn rules, one-way streets, addresses, businesses, distances and arrival times may be ' +
      'missing, out of date or wrong, and your GPS position can be off. Speed limits are shown only where known, are ' +
      'often missing outside Kentucky, may be matched to roads automatically and be wrong. They don\'t include school ' +
      'zones, work zones, or other temporary, seasonal or time-of-day limits, and they may be out of date. Posted signs ' +
      'control. We ' +
      'don\'t promise to update maps or to keep offering them. You can report errors to OpenStreetMap at ' +
      `openstreetmap.org. If you tell us about a dangerous error (${EMAIL}), we may fix it in a later map update, but ` +
      'don\'t rely on that.'],
    ['Open source', 'AcornMaps is free, open-source software under the MIT licence (github.com/grace-house-kids/acornmaps): ' +
      'you may use, copy, change and share its code under that licence. The map data has its own licence (see Map data ' +
      'and credits), and nothing here limits your rights under either. Don\'t use AcornMaps to break the law or to harm ' +
      'anyone.'],
    ['Downloads, ads and other companies', 'Maps download from GitHub. Before downloading a map over mobile data, ' +
      'AcornMaps asks first. Small checks for the list of maps and their sizes may use a little mobile data without ' +
      'asking when Wi-Fi is off. Any carrier charges are yours.\n\nAcornMaps is free and shows a full-screen KaiAds ad ' +
      'on some launches (about one in six), never before you have accepted these terms. It is designed not to show an ' +
      'ad during a trip; if one ever appears while you are moving, ignore it until you have stopped.\n\nKaiOS, the ' +
      'KaiStore, KaiAds, GitHub and your carrier are separate companies with their own terms, and we are not ' +
      'responsible for their services.'],
    ['NO WARRANTY', 'ACORNMAPS AND ITS MAPS, DIRECTIONS, VOICE PROMPTS, SPEED LIMITS AND OTHER CONTENT ARE PROVIDED ' +
      '"AS IS" AND "AS AVAILABLE", WITH ALL FAULTS. WE DISCLAIM ALL WARRANTIES, EXPRESS OR IMPLIED, INCLUDING ANY ' +
      'IMPLIED WARRANTY OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE, TITLE, NON-INFRINGEMENT OR ACCURACY. WE ' +
      'DO NOT PROMISE THAT ACORNMAPS OR ITS DATA IS ACCURATE, COMPLETE, CURRENT, SAFE OR LEGAL TO FOLLOW, OR THAT IT ' +
      'WILL WORK WITHOUT ERRORS OR INTERRUPTION.'],
    ['LIMIT OF LIABILITY', 'EXCEPT AS SAID UNDER "WHAT THESE LIMITS DON\'T AFFECT":\n(A) WE ARE NOT LIABLE FOR ANY ' +
      'INDIRECT, INCIDENTAL, SPECIAL, CONSEQUENTIAL, EXEMPLARY OR PUNITIVE DAMAGES, OR FOR LOST TIME, DATA OR PROFITS, ' +
      'FINES, TICKETS, TOLLS, FUEL OR DATA CHARGES, ARISING FROM ACORNMAPS OR THESE TERMS; AND\n(B) OUR TOTAL LIABILITY ' +
      'FOR ALL CLAIMS TOGETHER IS LIMITED TO US$1.\nTHESE LIMITS APPLY WHATEVER THE LEGAL THEORY, INCLUDING CONTRACT, ' +
      'TORT (INCLUDING NEGLIGENCE) AND STRICT LIABILITY, EVEN IF WE WERE TOLD THE LOSS WAS POSSIBLE. THEY ARE PART OF ' +
      'WHY ACORNMAPS IS FREE.'],
    ['What these limits don\'t affect', 'Nothing in these terms limits or excludes our liability for fraud, for harm we ' +
      'cause on purpose or through gross negligence, or for death or personal injury caused by our negligence.'],
    ['Ending', 'You can stop using AcornMaps at any time by deleting it. After you stop, the parts of these terms about ' +
      'risk, warranties, liability, disputes and general matters still apply.'],
    ['Changes to these terms', 'If these terms change, AcornMaps will show you the new version and a summary of what ' +
      'changed, and will ask you to accept it before you use AcornMaps again. Until you accept, the version you last ' +
      'accepted applies. A new version never applies to anything that happened before you accepted it.'],
    ['Disputes and governing law', 'These terms, and any dispute about them or AcornMaps, are governed by the laws of ' +
      'the State of [STATE] and U.S. federal law, without regard to conflict-of-law rules. If you are a consumer, this ' +
      'doesn\'t take away the protection of the mandatory consumer-protection rules of the state where you live.\n\n' +
      `Before you start a lawsuit, please email ${EMAIL} describing the problem and give us 30 days to try to resolve it.` +
      '\n\nEither of us may use small-claims court if the claim qualifies. Otherwise, any lawsuit must be brought in the ' +
      'state or federal courts for [COUNTY], [STATE], and we both agree to those courts\' jurisdiction, unless the law ' +
      'of the state where you live gives you the right to sue there. There is no arbitration.'],
    ['General', 'These terms are the whole agreement between you and us about AcornMaps. The privacy note explains how ' +
      'information is handled but isn\'t part of this contract. If a court finds any part of these terms unenforceable, ' +
      'the rest still applies. If we don\'t enforce a term, that doesn\'t waive it. You may not transfer these terms. We ' +
      'may transfer them to whoever takes over AcornMaps, and AcornMaps will tell you if that happens. If the short ' +
      'summary shown above these terms differs from them, these terms control.'],
    ['Map data and credits', 'Map data © OpenStreetMap contributors, under the Open Database License ' +
      '(openstreetmap.org/copyright). The AcornMaps map packs are made from that data, including business listings, ' +
      'lane hints and exit signs, and are available under the Open Database License at ' +
      'github.com/grace-house-kids/navigator-maps/releases. Addresses: U.S. Census Bureau TIGER/Line (public domain). ' +
      'State boundaries: U.S. Census Bureau cartographic boundary files (public domain). Kentucky speed limits: ' +
      'Kentucky Transportation Cabinet, State Road Speed Limits (CC0). Voice: recorded with Piper text-to-speech ' +
      '(GPL-3.0; not included in the app) using the "ljspeech" voice (MIT licence), trained on the LJ Speech dataset ' +
      '(public domain).'],
    ['Contact and copies', `Questions: ${EMAIL}. You can read these terms at any time in Options › Terms of use. Every ` +
      `version is kept unchanged at ${TERMS_URL}.`]
  ];

  const PRIVACY = [
    ['AcornMaps privacy note', `Version ${VERSION}, effective ${DATE}. Published by ${WHO}. This note explains how ` +
      'AcornMaps handles information. It is not part of the terms of use contract.\n\nIn short: we (Acorn Apps) ' +
      'receive nothing from the app. There is no account, no analytics, no crash reporting and no Acorn Apps server. Two ' +
      'other companies do get some information: GitHub, which hosts the maps, and KaiOS Technologies, which runs KaiAds.'],
    ['On your phone', 'AcornMaps uses your location only after you allow it in the phone\'s location prompt, and only to ' +
      'show where you are and give directions. Your saved places, recent destinations (name, location and time), ' +
      'settings, and a record of which terms version you accepted and when are kept in AcornMaps\'s storage on the ' +
      'phone. AcornMaps\'s own code doesn\'t send them to us or anyone else. Anyone who can use your phone can see your ' +
      'saved places and recent destinations.'],
    ['In the AcornMaps folder', 'Maps are stored in the AcornMaps folder on your memory card or in the phone\'s storage. ' +
      'Your saved places (not your recent destinations) are also copied to AcornMaps/saved-places.json in that folder, ' +
      'so they survive reinstalling. Anyone who has the memory card, connects the phone to a computer, or runs another ' +
      'app allowed to read phone storage can read that file.'],
    ['Deleting your information', 'Options › Delete saved places and history removes your saved places and recent ' +
      'destinations, including the copy in the AcornMaps folder. Uninstalling AcornMaps doesn\'t remove the AcornMaps ' +
      'folder: delete it with the Files app or a computer to remove the maps too.'],
    ['Maps and update checks (GitHub)', 'Maps, the list of maps and map updates come from GitHub, Inc. When you\'re on ' +
      'Wi-Fi, AcornMaps checks GitHub for map updates each time it starts, without asking. Checking the list of maps ' +
      'during setup or in Options › Maps may also use mobile data when Wi-Fi is off. Each time, GitHub receives your ' +
      'phone\'s internet (IP) address, the time, basic device information and which files were requested; for ' +
      'downloads, that shows which states\' maps you use. GitHub handles that information under its own privacy ' +
      'statement: docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement. We don\'t ask ' +
      'GitHub for information about who downloaded. There is no setting to turn the update check off; it doesn\'t run ' +
      'when Wi-Fi is off.'],
    ['Ads (KaiAds)', 'AcornMaps includes KaiAds, an ad service from KaiOS Technologies. KaiAds code loads only after you ' +
      'accept the terms, and only on launches that show an ad. While it runs it is part of the AcornMaps app, so it ' +
      'could technically read what AcornMaps stores on the phone (such as saved places) and use the location permission ' +
      'you gave AcornMaps. AcornMaps doesn\'t give it that information. [KAIADS TRAFFIC CHECK: what KaiAds sent when ' +
      'tested on the phone, and on what date.] KaiAds may collect information such as device identifiers, your IP ' +
      'address, network and carrier, and which ads you see or open, and may use it to show and measure ads, possibly ' +
      'over time and across apps. Its use of information is governed by the KaiOS privacy policy: ' +
      'kaiostech.com/privacy-policy.'],
    ['If you email us', 'We receive your email address and your message, and use them only to reply or to look into a ' +
      'map problem you report. We delete them within 12 months, unless we need to keep them to deal with a legal claim ' +
      'or to fix a map problem.'],
    ['Phone system and store', 'KaiOS, the KaiStore and your mobile carrier may collect information under their own ' +
      'policies. We don\'t control them.'],
    ['Do Not Track', 'AcornMaps\'s own code doesn\'t track you across other apps or websites, so it doesn\'t change what ' +
      'it does when it receives a Do Not Track signal. KaiAds, which runs inside AcornMaps when an ad is shown, may ' +
      'track across apps; see its policy for how it handles such signals and for any opt-out choices.'],
    ['Your choices', 'You can deny or revoke location access in the phone\'s Settings; AcornMaps then can\'t show your ' +
      'position. You can keep Wi-Fi off to stop update checks, and use Wi-Fi only for downloads. You can delete your ' +
      'information as described above at any time.'],
    ['Children', 'AcornMaps is only for people 18 or older, and we do not knowingly collect personal information from ' +
      'children. If you believe a child has sent us personal information, for example by email, contact us and we will ' +
      'delete it. For information KaiAds may hold, contact KaiOS Technologies.'],
    ['Changes', 'If this note changes, AcornMaps will show a notice with the new version the next time it opens. If a ' +
      `change would mean collecting or sharing more information, AcornMaps will ask for your agreement first. Past ` +
      `versions stay at ${TERMS_URL}.`],
    ['Contact', `[LEGAL NAME] (Acorn Apps), ${EMAIL}.`]
  ];

  const ACCEPT_KEY = 'acornmaps.terms';
  const RECORD_KEY = 'acornmaps.termsRecord';

  const sec = (list) => list.map(([h, t]) => `${h.toUpperCase() === h ? h : h.toUpperCase()}\n${t}`).join('\n\n');

  const AcornTerms = {
    VERSION, DATE, SUMMARY, ADVISAL, TERMS, PRIVACY,
    accepted() { try { return localStorage.getItem(ACCEPT_KEY) === VERSION; } catch (_) { return false; } },
    /** Accept: version, a fingerprint of the exact text shown, app version, time and method (kept on the phone only). */
    accept(appVersion) {
      const record = { version: VERSION, textHash: fingerprint(this.agreeText()), app: appVersion || '', at: new Date().toISOString(),
        method: 'scrolled to end, I agree, Agree' };
      localStorage.setItem(RECORD_KEY, JSON.stringify(record));
      localStorage.setItem(ACCEPT_KEY, VERSION);
      return record;
    },
    record() { try { const r = JSON.parse(localStorage.getItem(RECORD_KEY) || 'null'); return r && r.version === VERSION ? r : null; } catch (_) { return null; } },
    termsText() { return sec(TERMS); },
    privacyText() { return sec(PRIVACY); },
    /** What the I agree screen shows (and what an acceptance fingerprints): summary, then the full terms. The privacy
     *  note isn't part of the contract; it's one press away in Options › Privacy and on the website. */
    agreeText() { return `${SUMMARY}\n\n${sec(TERMS)}\n\nThe privacy note: Options › Privacy.`; },
    /** Everything (for checking blanks). */
    fullText() { return `${SUMMARY}\n\n${sec(TERMS)}\n\nPRIVACY NOTE\n\n${sec(PRIVACY)}`; },
    /** [BRACKETED] blanks still to fill before release. */
    placeholders() { return [...new Set((this.fullText() + ADVISAL).match(/\[[A-Z][A-Z ,:']+[^\]]*\]/g) || [])]; },
    /** Markdown pages for the website (build.py). */
    markdown(which) {
      const list = which === 'privacy' ? PRIVACY : TERMS;
      return list.map(([h, t], i) => `${i ? '## ' : '# '}${h}\n\n${t}\n`).join('\n');
    }
  };

  /** FNV-1a 64-bit fingerprint (hex) of the text: enough to show which exact wording was accepted. */
  function fingerprint(s) {
    let h1 = 0x811c9dc5, h2 = 0x01000193 ^ s.length;
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x5bd1e995) >>> 0;
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }
  AcornTerms.fingerprint = fingerprint;

  exports.AcornTerms = AcornTerms;
})(typeof module !== 'undefined' ? module.exports : window);
