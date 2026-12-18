// Naukri only understands city names. Map common localities/spellings to the city Naukri expects.
const ALIASES = {
  madapur: "Hyderabad", gachibowli: "Hyderabad", "hitec city": "Hyderabad", "hitech city": "Hyderabad",
  kondapur: "Hyderabad", "banjara hills": "Hyderabad", "jubilee hills": "Hyderabad", kukatpally: "Hyderabad",
  bangalore: "Bengaluru", gurgaon: "Gurugram", vizag: "Visakhapatnam", bombay: "Mumbai", madras: "Chennai"
};

// cities: canonical names to send to the portal. terms: lowercase strings to look for in a job's location text.
export function resolveLocations(list = []) {
  const cities = [], terms = [];
  for (const raw of list) {
    const name = String(raw || "").trim();
    if (!name) continue;
    const city = ALIASES[name.toLowerCase()] || name;
    if (!cities.includes(city)) cities.push(city);
    for (const term of [name.toLowerCase(), city.toLowerCase()]) if (!terms.includes(term)) terms.push(term);
  }
  return { cities, terms };
}
