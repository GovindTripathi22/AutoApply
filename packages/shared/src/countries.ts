export interface CountryRegionOption {
  code: string;
  name: string;
  aliases: string[];
  popular?: boolean;
  isRegion?: boolean;
}

/**
 * Curated popular hiring regions shown at the top of the Country / Region filter,
 * followed by all 195 ISO sovereign countries alphabetically.
 */
export const POPULAR_REGION_OPTIONS: CountryRegionOption[] = [
  {
    code: 'WORLDWIDE',
    name: 'Worldwide / Remote',
    aliases: ['worldwide', 'anywhere', 'global', 'international', 'remote'],
    popular: true,
    isRegion: true,
  },
  {
    code: 'IN',
    name: 'India',
    aliases: [
      'india',
      'indian',
      'bengaluru',
      'bangalore',
      'blr',
      'mumbai',
      'bombay',
      'new delhi',
      'delhi',
      'delhi ncr',
      'ncr',
      'hyderabad',
      'pune',
      'chennai',
      'madras',
      'noida',
      'gurgaon',
      'gurugram',
      'kolkata',
      'ahmedabad',
      'jaipur',
      'kochi',
      'cochin',
      'chandigarh',
      'indore',
      'coimbatore',
      'thiruvananthapuram',
      'trivandrum',
      'ist',
    ],
    popular: true,
  },
  {
    code: 'US',
    name: 'United States (USA)',
    aliases: [
      'united states',
      'united states of america',
      'usa',
      'u.s.a.',
      'u.s.',
      'us',
      'san francisco',
      'bay area',
      'silicon valley',
      'new york',
      'nyc',
      'manhattan',
      'brooklyn',
      'seattle',
      'austin',
      'boston',
      'chicago',
      'los angeles',
      'denver',
      'atlanta',
      'miami',
      'dallas',
      'houston',
      'washington dc',
      'washington, dc',
      'california',
      'texas',
      'massachusetts',
      'florida',
      'illinois',
      'colorado',
      'north carolina',
      'virginia',
      'georgia',
      'palo alto',
      'mountain view',
      'menlo park',
      'cupertino',
      'redmond',
      'bellevue',
      'americas',
      'north america',
    ],
    popular: true,
  },
  {
    code: 'GB',
    name: 'United Kingdom (UK)',
    aliases: [
      'united kingdom',
      'uk',
      'u.k.',
      'great britain',
      'britain',
      'england',
      'scotland',
      'wales',
      'northern ireland',
      'london',
      'manchester',
      'edinburgh',
      'bristol',
      'cambridge',
      'oxford',
      'birmingham',
      'leeds',
      'glasgow',
      'belfast',
    ],
    popular: true,
  },
  {
    code: 'CA',
    name: 'Canada',
    aliases: [
      'canada',
      'canadian',
      'toronto',
      'vancouver',
      'montreal',
      'ottawa',
      'waterloo',
      'calgary',
      'edmonton',
      'ontario',
      'quebec',
      'british columbia',
      'alberta',
    ],
    popular: true,
  },
  {
    code: 'DE',
    name: 'Germany',
    aliases: [
      'germany',
      'deutschland',
      'berlin',
      'munich',
      'münchen',
      'munchen',
      'hamburg',
      'frankfurt',
      'cologne',
      'köln',
      'stuttgart',
      'düsseldorf',
      'dusseldorf',
      'leipzig',
      'freiburg',
    ],
    popular: true,
  },
  {
    code: 'AU',
    name: 'Australia',
    aliases: ['australia', 'sydney', 'melbourne', 'brisbane', 'perth', 'adelaide', 'canberra', 'anz'],
    popular: true,
  },
  {
    code: 'SG',
    name: 'Singapore',
    aliases: ['singapore', 'sg'],
    popular: true,
  },
  {
    code: 'AE',
    name: 'United Arab Emirates',
    aliases: ['united arab emirates', 'uae', 'dubai', 'abu dhabi', 'sharjah'],
    popular: true,
  },
  {
    code: 'EU',
    name: 'Europe (EU / EMEA)',
    aliases: [
      'europe',
      'european union',
      'eu',
      'emea',
      'cet',
      'cest',
      'germany',
      'france',
      'netherlands',
      'spain',
      'italy',
      'poland',
      'ireland',
      'sweden',
      'switzerland',
      'portugal',
      'austria',
      'belgium',
      'denmark',
      'norway',
      'finland',
      'czech',
      'romania',
      'london',
      'berlin',
      'paris',
      'amsterdam',
      'dublin',
      'madrid',
      'barcelona',
      'zurich',
      'stockholm',
      'warsaw',
      'lisbon',
    ],
    popular: true,
    isRegion: true,
  },
];

const EXTRA_ALIASES_BY_CODE: Record<string, string[]> = {
  IN: POPULAR_REGION_OPTIONS.find((r) => r.code === 'IN')!.aliases,
  US: POPULAR_REGION_OPTIONS.find((r) => r.code === 'US')!.aliases,
  GB: POPULAR_REGION_OPTIONS.find((r) => r.code === 'GB')!.aliases,
  CA: POPULAR_REGION_OPTIONS.find((r) => r.code === 'CA')!.aliases,
  DE: POPULAR_REGION_OPTIONS.find((r) => r.code === 'DE')!.aliases,
  AU: POPULAR_REGION_OPTIONS.find((r) => r.code === 'AU')!.aliases,
  SG: POPULAR_REGION_OPTIONS.find((r) => r.code === 'SG')!.aliases,
  AE: POPULAR_REGION_OPTIONS.find((r) => r.code === 'AE')!.aliases,
  FR: ['france', 'paris', 'lyon', 'marseille', 'toulouse', 'bordeaux', 'lille'],
  NL: ['netherlands', 'holland', 'amsterdam', 'rotterdam', 'utrecht', 'eindhoven', 'the hague'],
  IE: ['ireland', 'dublin', 'cork', 'galway'],
  ES: ['spain', 'españa', 'espana', 'madrid', 'barcelona', 'valencia', 'seville', 'malaga'],
  IT: ['italy', 'italia', 'milan', 'milano', 'rome', 'roma', 'turin', 'bologna', 'florence'],
  PL: ['poland', 'polska', 'warsaw', 'warszawa', 'krakow', 'kraków', 'wroclaw', 'gdansk', 'poznan'],
  PT: ['portugal', 'lisbon', 'lisboa', 'porto'],
  SE: ['sweden', 'sverige', 'stockholm', 'gothenburg', 'malmo', 'malmö'],
  CH: ['switzerland', 'schweiz', 'suisse', 'zurich', 'zürich', 'geneva', 'basel', 'bern', 'lausanne'],
  AT: ['austria', 'österreich', 'osterreich', 'vienna', 'wien', 'graz', 'salzburg'],
  BE: ['belgium', 'brussels', 'antwerp', 'ghent'],
  DK: ['denmark', 'copenhagen', 'aarhus'],
  NO: ['norway', 'oslo', 'bergen', 'trondheim'],
  FI: ['finland', 'helsinki', 'tampere', 'espoo'],
  CZ: ['czech republic', 'czechia', 'prague', 'praha', 'brno'],
  RO: ['romania', 'bucharest', 'cluj', 'timisoara', 'iasi'],
  BR: ['brazil', 'brasil', 'sao paulo', 'são paulo', 'rio de janeiro', 'belo horizonte', 'curitiba', 'latam'],
  MX: ['mexico', 'méxico', 'mexico city', 'cdmx', 'guadalajara', 'monterrey', 'latam'],
  AR: ['argentina', 'buenos aires', 'cordoba', 'latam'],
  CO: ['colombia', 'bogota', 'bogotá', 'medellin', 'medellín', 'latam'],
  CL: ['chile', 'santiago', 'latam'],
  JP: ['japan', 'tokyo', 'osaka', 'kyoto', 'yokohama', 'fukuoka'],
  KR: ['south korea', 'korea', 'republic of korea', 'seoul', 'busan', 'pangyo'],
  CN: ['china', 'beijing', 'shanghai', 'shenzhen', 'hangzhou', 'guangzhou', 'chengdu'],
  TW: ['taiwan', 'taipei', 'hsinchu'],
  IL: ['israel', 'tel aviv', 'jerusalem', 'haifa', 'herzliya'],
  NZ: ['new zealand', 'auckland', 'wellington', 'christchurch', 'anz'],
  ZA: ['south africa', 'cape town', 'johannesburg', 'pretoria', 'durban'],
  NG: ['nigeria', 'lagos', 'abuja'],
  KE: ['kenya', 'nairobi'],
  EG: ['egypt', 'cairo', 'alexandria'],
  SA: ['saudi arabia', 'riyadh', 'jeddah', 'dammam', 'ksa'],
  QA: ['qatar', 'doha'],
  ID: ['indonesia', 'jakarta', 'bandung', 'bali', 'surabaya'],
  MY: ['malaysia', 'kuala lumpur', 'penang'],
  PH: ['philippines', 'manila', 'cebu', 'makati', 'taguig'],
  VN: ['vietnam', 'ho chi minh', 'hanoi', 'da nang'],
  TH: ['thailand', 'bangkok', 'chiang mai'],
  PK: ['pakistan', 'lahore', 'karachi', 'islamabad'],
  BD: ['bangladesh', 'dhaka', 'chittagong'],
  LK: ['sri lanka', 'colombo'],
  NP: ['nepal', 'kathmandu'],
  TR: ['turkey', 'türkiye', 'turkiye', 'istanbul', 'ankara', 'izmir'],
  UA: ['ukraine', 'kyiv', 'kiev', 'lviv'],
  GR: ['greece', 'athens', 'thessaloniki'],
  HU: ['hungary', 'budapest'],
  BG: ['bulgaria', 'sofia'],
  HR: ['croatia', 'zagreb'],
  EE: ['estonia', 'tallinn'],
  LT: ['lithuania', 'vilnius'],
  LV: ['latvia', 'riga'],
  SK: ['slovakia', 'bratislava'],
  SI: ['slovenia', 'ljubljana'],
  RS: ['serbia', 'belgrade'],
  LU: ['luxembourg'],
  MT: ['malta'],
  CY: ['cyprus', 'limassol', 'nicosia'],
  IS: ['iceland', 'reykjavik'],
  HK: ['hong kong'],
};

const RAW_ISO_COUNTRIES: Array<[string, string]> = [
  ['AF', 'Afghanistan'],
  ['AL', 'Albania'],
  ['DZ', 'Algeria'],
  ['AD', 'Andorra'],
  ['AO', 'Angola'],
  ['AG', 'Antigua and Barbuda'],
  ['AR', 'Argentina'],
  ['AM', 'Armenia'],
  ['AU', 'Australia'],
  ['AT', 'Austria'],
  ['AZ', 'Azerbaijan'],
  ['BS', 'Bahamas'],
  ['BH', 'Bahrain'],
  ['BD', 'Bangladesh'],
  ['BB', 'Barbados'],
  ['BY', 'Belarus'],
  ['BE', 'Belgium'],
  ['BZ', 'Belize'],
  ['BJ', 'Benin'],
  ['BT', 'Bhutan'],
  ['BO', 'Bolivia'],
  ['BA', 'Bosnia and Herzegovina'],
  ['BW', 'Botswana'],
  ['BR', 'Brazil'],
  ['BN', 'Brunei'],
  ['BG', 'Bulgaria'],
  ['BF', 'Burkina Faso'],
  ['BI', 'Burundi'],
  ['CV', 'Cabo Verde'],
  ['KH', 'Cambodia'],
  ['CM', 'Cameroon'],
  ['CA', 'Canada'],
  ['CF', 'Central African Republic'],
  ['TD', 'Chad'],
  ['CL', 'Chile'],
  ['CN', 'China'],
  ['CO', 'Colombia'],
  ['KM', 'Comoros'],
  ['CG', 'Congo'],
  ['CD', 'Congo (Democratic Republic)'],
  ['CR', 'Costa Rica'],
  ['CI', "Côte d'Ivoire"],
  ['HR', 'Croatia'],
  ['CU', 'Cuba'],
  ['CY', 'Cyprus'],
  ['CZ', 'Czechia'],
  ['DK', 'Denmark'],
  ['DJ', 'Djibouti'],
  ['DM', 'Dominica'],
  ['DO', 'Dominican Republic'],
  ['EC', 'Ecuador'],
  ['EG', 'Egypt'],
  ['SV', 'El Salvador'],
  ['GQ', 'Equatorial Guinea'],
  ['ER', 'Eritrea'],
  ['EE', 'Estonia'],
  ['SZ', 'Eswatini'],
  ['ET', 'Ethiopia'],
  ['FJ', 'Fiji'],
  ['FI', 'Finland'],
  ['FR', 'France'],
  ['GA', 'Gabon'],
  ['GM', 'Gambia'],
  ['GE', 'Georgia'],
  ['DE', 'Germany'],
  ['GH', 'Ghana'],
  ['GR', 'Greece'],
  ['GD', 'Grenada'],
  ['GT', 'Guatemala'],
  ['GN', 'Guinea'],
  ['GW', 'Guinea-Bissau'],
  ['GY', 'Guyana'],
  ['HT', 'Haiti'],
  ['HN', 'Honduras'],
  ['HK', 'Hong Kong'],
  ['HU', 'Hungary'],
  ['IS', 'Iceland'],
  ['IN', 'India'],
  ['ID', 'Indonesia'],
  ['IR', 'Iran'],
  ['IQ', 'Iraq'],
  ['IE', 'Ireland'],
  ['IL', 'Israel'],
  ['IT', 'Italy'],
  ['JM', 'Jamaica'],
  ['JP', 'Japan'],
  ['JO', 'Jordan'],
  ['KZ', 'Kazakhstan'],
  ['KE', 'Kenya'],
  ['KI', 'Kiribati'],
  ['KP', 'Korea (North)'],
  ['KR', 'South Korea'],
  ['KW', 'Kuwait'],
  ['KG', 'Kyrgyzstan'],
  ['LA', 'Laos'],
  ['LV', 'Latvia'],
  ['LB', 'Lebanon'],
  ['LS', 'Lesotho'],
  ['LR', 'Liberia'],
  ['LY', 'Libya'],
  ['LI', 'Liechtenstein'],
  ['LT', 'Lithuania'],
  ['LU', 'Luxembourg'],
  ['MG', 'Madagascar'],
  ['MW', 'Malawi'],
  ['MY', 'Malaysia'],
  ['MV', 'Maldives'],
  ['ML', 'Mali'],
  ['MT', 'Malta'],
  ['MH', 'Marshall Islands'],
  ['MR', 'Mauritania'],
  ['MU', 'Mauritius'],
  ['MX', 'Mexico'],
  ['FM', 'Micronesia'],
  ['MD', 'Moldova'],
  ['MC', 'Monaco'],
  ['MN', 'Mongolia'],
  ['ME', 'Montenegro'],
  ['MA', 'Morocco'],
  ['MZ', 'Mozambique'],
  ['MM', 'Myanmar'],
  ['NA', 'Namibia'],
  ['NR', 'Nauru'],
  ['NP', 'Nepal'],
  ['NL', 'Netherlands'],
  ['NZ', 'New Zealand'],
  ['NI', 'Nicaragua'],
  ['NE', 'Niger'],
  ['NG', 'Nigeria'],
  ['MK', 'North Macedonia'],
  ['NO', 'Norway'],
  ['OM', 'Oman'],
  ['PK', 'Pakistan'],
  ['PW', 'Palau'],
  ['PS', 'Palestine'],
  ['PA', 'Panama'],
  ['PG', 'Papua New Guinea'],
  ['PY', 'Paraguay'],
  ['PE', 'Peru'],
  ['PH', 'Philippines'],
  ['PL', 'Poland'],
  ['PT', 'Portugal'],
  ['QA', 'Qatar'],
  ['RO', 'Romania'],
  ['RU', 'Russia'],
  ['RW', 'Rwanda'],
  ['KN', 'Saint Kitts and Nevis'],
  ['LC', 'Saint Lucia'],
  ['VC', 'Saint Vincent and the Grenadines'],
  ['WS', 'Samoa'],
  ['SM', 'San Marino'],
  ['ST', 'Sao Tome and Principe'],
  ['SA', 'Saudi Arabia'],
  ['SN', 'Senegal'],
  ['RS', 'Serbia'],
  ['SC', 'Seychelles'],
  ['SL', 'Sierra Leone'],
  ['SG', 'Singapore'],
  ['SK', 'Slovakia'],
  ['SI', 'Slovenia'],
  ['SB', 'Solomon Islands'],
  ['SO', 'Somalia'],
  ['ZA', 'South Africa'],
  ['SS', 'South Sudan'],
  ['ES', 'Spain'],
  ['LK', 'Sri Lanka'],
  ['SD', 'Sudan'],
  ['SR', 'Suriname'],
  ['SE', 'Sweden'],
  ['CH', 'Switzerland'],
  ['SY', 'Syria'],
  ['TW', 'Taiwan'],
  ['TJ', 'Tajikistan'],
  ['TZ', 'Tanzania'],
  ['TH', 'Thailand'],
  ['TL', 'Timor-Leste'],
  ['TG', 'Togo'],
  ['TO', 'Tonga'],
  ['TT', 'Trinidad and Tobago'],
  ['TN', 'Tunisia'],
  ['TR', 'Turkey'],
  ['TM', 'Turkmenistan'],
  ['TV', 'Tuvalu'],
  ['UG', 'Uganda'],
  ['UA', 'Ukraine'],
  ['AE', 'United Arab Emirates'],
  ['GB', 'United Kingdom'],
  ['US', 'United States'],
  ['UY', 'Uruguay'],
  ['UZ', 'Uzbekistan'],
  ['VU', 'Vanuatu'],
  ['VA', 'Vatican City'],
  ['VE', 'Venezuela'],
  ['VN', 'Vietnam'],
  ['YE', 'Yemen'],
  ['ZM', 'Zambia'],
  ['ZW', 'Zimbabwe'],
];

export const ALL_COUNTRIES: CountryRegionOption[] = RAW_ISO_COUNTRIES.map(([code, name]) => ({
  code,
  name,
  aliases: Array.from(new Set([name.toLowerCase(), ...(EXTRA_ALIASES_BY_CODE[code] ?? [])])),
}));

const LOOKUP_BY_CODE = new Map<string, CountryRegionOption>();
for (const c of ALL_COUNTRIES) {
  LOOKUP_BY_CODE.set(c.code.toUpperCase(), c);
}
for (const r of POPULAR_REGION_OPTIONS) {
  LOOKUP_BY_CODE.set(r.code.toUpperCase(), r);
}

// 2-letter US state abbreviations that appear as ", CA", ", NY", ", TX", etc.
const US_STATE_ABBREVS_RE =
  /,\s*(?:AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/;

/**
 * Find a CountryRegionOption by ISO code, full name, or common alias (e.g. "US", "USA", "India", "UK", "Germany").
 */
export function findCountryOrRegion(query: string): CountryRegionOption | null {
  const clean = query.trim();
  if (!clean) return null;

  const upper = clean.toUpperCase();
  const byCode = LOOKUP_BY_CODE.get(upper);
  if (byCode) return byCode;

  const lower = clean.toLowerCase();
  for (const r of POPULAR_REGION_OPTIONS) {
    if (r.name.toLowerCase() === lower || r.aliases.includes(lower)) {
      return r;
    }
  }
  for (const c of ALL_COUNTRIES) {
    if (c.name.toLowerCase() === lower || c.aliases.includes(lower)) {
      return c;
    }
  }
  return null;
}

/**
 * Returns the clean display/search name for a selected country code (e.g. "IN" -> "India", "US" -> "United States").
 */
export function getCountrySearchLabel(codeOrName: string): string {
  const clean = codeOrName.trim();
  if (!clean || clean === 'all') return '';
  if (clean.toUpperCase() === 'WORLDWIDE') return 'Remote';
  if (clean.toUpperCase() === 'US') return 'United States';
  if (clean.toUpperCase() === 'GB') return 'United Kingdom';
  if (clean.toUpperCase() === 'EU') return 'Europe';
  const found = findCountryOrRegion(clean);
  return found ? found.name : clean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isUnrestrictedWorldwideLocation(locLower: string, remoteFlag: boolean): boolean {
  if (
    /\b(worldwide|anywhere|global|all\s+countries|international|remote\s*-\s*global|remote\s*\(worldwide\)|remote\s*\/\s*anywhere)\b/i.test(
      locLower
    )
  ) {
    return true;
  }
  // Plain "Remote" or "Remote / Flexible" with no specific country/region restriction attached
  if (
    locLower === 'remote' ||
    locLower === 'fully remote' ||
    locLower === '100% remote' ||
    locLower === 'remote (anywhere)' ||
    locLower === 'remote, worldwide' ||
    (remoteFlag && (!locLower || locLower === 'unspecified'))
  ) {
    return true;
  }
  return false;
}

/**
 * Checks whether a job's location matches a selected country code, country name, region, or city query.
 * - Matches exact country names, common abbreviations, and major cities/states.
 * - Includes genuinely worldwide/unrestricted remote jobs for any country filter.
 * - Strictly avoids false positives (e.g., English word "in" does not match India; US-only remote does not match India).
 */
export function matchesCountryOrRegion(
  jobLocation: string,
  remoteFlag: boolean,
  selectedQuery?: string
): boolean {
  const rawQuery = (selectedQuery ?? '').trim();
  if (!rawQuery || /^(all|any|anywhere)$/i.test(rawQuery)) {
    return true;
  }

  const locRaw = (jobLocation || '').trim();
  const locLower = locRaw.toLowerCase();
  const isRemote =
    remoteFlag ||
    /\b(remote|anywhere|worldwide|distributed|global|work from home|wfh)\b/i.test(locLower);

  if (rawQuery.toUpperCase() === 'WORLDWIDE' || /^(worldwide|global)$/i.test(rawQuery)) {
    return isUnrestrictedWorldwideLocation(locLower, remoteFlag) || isRemote;
  }

  if (/^remote$/i.test(rawQuery)) {
    return isRemote;
  }

  // Unrestricted worldwide/anywhere remote jobs are open from any country
  if (isUnrestrictedWorldwideLocation(locLower, remoteFlag)) {
    return true;
  }

  const matchedOption = findCountryOrRegion(rawQuery);
  if (matchedOption) {
    // Check US state abbreviations like "Austin, TX" or "San Francisco, CA" for United States
    if (matchedOption.code === 'US' && US_STATE_ABBREVS_RE.test(locRaw)) {
      return true;
    }

    // Check explicit uppercase ISO code suffix like ", IN" or "(IN)" (case-sensitive so ", in person" never matches)
    if (matchedOption.code === 'IN' && /(?:,\s*IN\b|\(IN\)|[Rr]emote\s*-\s*IN\b)/.test(locRaw)) {
      return true;
    }

    for (const alias of matchedOption.aliases) {
      if (alias.length <= 3) {
        // Strict word boundary for short tokens like "us", "uk", "sg", "eu", "uae", "blr", "nyc"
        const re = new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i');
        if (re.test(locLower)) return true;
      } else {
        const re = new RegExp(`\\b${escapeRegExp(alias)}\\b`, 'i');
        if (re.test(locLower)) return true;
      }
    }
    return false;
  }

  // Free-text fallback (e.g., custom city or multi-token query like "Bengaluru, India")
  const tokens = rawQuery
    .toLowerCase()
    .split(/[,;/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  if (tokens.length === 0) return true;

  for (const token of tokens) {
    const tokenOption = findCountryOrRegion(token);
    if (tokenOption && matchesCountryOrRegion(jobLocation, remoteFlag, tokenOption.code)) {
      return true;
    }
    if (token.length <= 2) {
      const re = new RegExp(`\\b${escapeRegExp(token)}\\b`, 'i');
      if (re.test(locLower)) return true;
    } else if (locLower.includes(token)) {
      return true;
    }
  }

  return false;
}
