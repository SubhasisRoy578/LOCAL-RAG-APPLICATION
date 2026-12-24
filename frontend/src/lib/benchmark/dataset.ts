/**
 * Built-in test collection for the search benchmark.
 * These are short multi-section documents written for evaluation, processed in
 * memory with the real chunker and the real embedding model. Nothing is saved
 * or sent away.
 *
 * Relevance is judged per chunk by a snippet: a chunk is relevant when it
 * contains the snippet text. Grade 2 = direct answer, grade 1 = related.
 */

export type QueryCategory = 'keyword' | 'paraphrase' | 'mixed';

export interface BenchmarkDocument {
  id: string;
  name: string;
  kind: 'txt' | 'md';
  text: string;
}

export interface BenchmarkRelevant {
  snippet: string;
  grade: 1 | 2;
}

export interface BenchmarkQuery {
  id: string;
  query: string;
  category: QueryCategory;
  relevant: BenchmarkRelevant[];
}

export const BENCHMARK_NAME = 'Built-in test collection v1';

export const BENCHMARK_DOCUMENTS: BenchmarkDocument[] = [
  {
    id: 'bench-solar',
    name: 'solar-panels.txt',
    kind: 'txt',
    text: "Solar panels turn sunlight into electricity with photovoltaic cells. Each cell is a thin layer of silicon that releases electrons when light hits it. Many cells are joined into a panel, and many panels form an array on a roof or in a field. A typical home panel produces between 250 and 400 watts of power, so ten panels make a system of about three to four kilowatts. Panels work best in direct sun and produce less on cloudy days. A shadow from a tree or a chimney can lower the output of a whole string of panels, so installers plan the layout with care. Before buying, owners check the roof direction, the local climate and the price of electricity from the grid.\n\nThe inverter changes direct current from the panels into alternating current for the home. It is often the first part that needs service, and most makers give a warranty of five to ten years. A meter records the power that the system sends to the grid. Under net metering rules, extra power earns a credit on the next bill. Dust, snow and shade lower the output, so panels need cleaning a few times a year, and rain usually does most of that work. In many places a solar system pays for itself in seven to ten years. Buyers should compare at least three written quotes and ask about insurance for roof damage.\n\nA home battery stores extra solar power for the evening and for short power cuts. Most home batteries use lithium iron phosphate cells and hold between five and fifteen kilowatt hours. A battery is still costly, so it is usually added after the panels, not with them. A control box decides when to use power from the panels, the battery or the grid. In winter a battery can fill up on a sunny afternoon and run lights and a fridge for several hours. Owners should check whether their power company allows battery power to be fed back to the grid.",
  },
  {
    id: 'bench-electric-cars',
    name: 'electric-cars.md',
    kind: 'md',
    text: "# Electric cars\n\nAn electric car has an electric motor and a large battery instead of a fuel engine. The battery stores energy in lithium cells and is charged at home from a wall socket or at a public fast charger. A full charge at a fast charger often takes twenty to forty minutes, while a home wall box takes several hours overnight. Electric cars have fewer moving parts than petrol cars, so there is no engine oil to change and the brakes last longer. Regenerative braking slows the car by turning the motor into a generator, which sends energy back to the battery. Drivers say the smooth and quiet ride is one of the best parts of an electric car.\n\nMost new electric cars can travel between 300 and 500 kilometers on one full charge, but the real range depends on speed, hills and weather. Range drops in cold weather and at high speed, because the battery works slower and cabin heating uses power. Some cars offer a heat pump that warms the cabin with less battery power. Charging at night is often cheaper than daytime charging when the power price has off-peak rates. A normal household socket gives only a slow charge, so many owners install a dedicated wall box in the garage. Electric cars need less service than petrol cars, but the battery is the most costly part to replace.\n\nBattery packs in electric cars often come with a warranty of eight years or 160,000 kilometers. Even after that time, most packs still keep about seventy percent of their capacity. Old car batteries can be reused in storage rooms or recycled to recover lithium, nickel and cobalt. A used electric car from year four or five can cost much less than a new one. Buyers should ask for a battery health report before they pay. Government grants for chargers and for new electric cars change from year to year, so check the current rules before you order.",
  },
  {
    id: 'bench-sleep',
    name: 'sleep.md',
    kind: 'md',
    text: "# Sleep and rest\n\nMost adults need seven to nine hours of sleep each night, while teenagers need eight to ten. Sleep happens in cycles of light sleep, deep sleep and rapid eye movement sleep. One cycle lasts about ninety minutes, so a full night has four to six cycles. During deep sleep the body repairs tissue and releases growth hormone. During rapid eye movement sleep the brain sorts memories and the eyes move quickly under closed lids. Not enough sleep weakens attention, mood and the immune system. A regular bedtime and a cool dark room help the body know when it is time to rest.\n\nInsomnia is the habit of lying awake for a long time before falling asleep or waking too early. Some people fall asleep at the start of the night but wake at three in the morning and cannot return to sleep. A busy mind is a common cause, and worry about sleep can make it worse. Good sleep habits include a dark cool room, a regular bedtime and no screens one hour before bed. Experts also suggest getting up at the same time every day and keeping the bedroom for rest only. A short walk in daylight in the morning helps set the body clock.\n\nMelatonin is a hormone that helps the body prepare for sleep, and some people take a small dose to adjust their clock. The body makes melatonin when the light fades in the evening. Caffeine late in the day can keep you awake, and alcohol may help you fall asleep but it breaks deep sleep later. A heavy meal right before bed can also cause poor sleep. If poor sleep lasts more than three nights a week for several weeks and harms daytime work, see a doctor. Medicines and breathing problems such as sleep apnea are some of the causes that need medical checks.",
  },
  {
    id: 'bench-compost',
    name: 'garden-compost.md',
    kind: 'md',
    text: "# Garden compost\n\nCompost is made from garden and kitchen waste that breaks down into a dark rich soil. A good compost pile needs a mix of brown material, such as dry leaves and cardboard, and green material, such as grass clippings and vegetable peels. Brown material adds carbon and green material adds nitrogen. The best mix is about three parts brown to one part green. Chop large stems and corn cobs into smaller pieces so they rot faster. Keep the compost in a bin or a covered heap so rain does not wash away the nutrients. Start with a layer of twigs on the ground to let air in from below.\n\nKeep the pile as wet as a squeezed sponge and turn it every week or two so air can reach the middle. Worms and bacteria do most of the work. Small pieces break down faster than large ones. A pile can get hot in the center from the heat of the microbes, and this heat helps kill weed seeds. Finished compost is crumbly, smells earthy and can be spread as mulch around plants. The process takes about two to six months in summer and longer in winter. Add a little soil or old compost to a new pile to bring in the tiny helpers.\n\nNot every kitchen scrap belongs on the compost heap. Meat, fish, bones and greasy food attract rats and flies, so keep them out of a simple garden bin. Cooked food with sauce or oil also slows the pile. Tea bags, coffee grounds, egg shells and fruit peels are fine. Paper towels without plastic can go in as brown material. In a small garden you can dig kitchen scraps straight into a trench and cover them with soil. Use gloves and wash your hands after turning the pile, and keep the bin away from the house wall.",
  },
  {
    id: 'bench-bees',
    name: 'bees.md',
    kind: 'md',
    text: "# Honeybees\n\nHoneybees live in colonies with one queen, many worker females and a few male drones. The queen can lay more than a thousand eggs a day in summer. Workers clean the hive, nurse the young, guard the door and collect food in the field. They build honeycombs from wax that their own bodies make. A strong colony can have forty to sixty thousand bees in the middle of summer. In winter the bees crowd around the queen and shiver their wings to keep the center of the cluster warm. A colony may eat through many kilograms of stored honey during a long cold winter.\n\nWorkers collect nectar and pollen from flowers. As they move from bloom to bloom, pollen sticks to their bodies and pollinates the plants, which helps fruit and seeds form. Back in the hive, nectar is stored in wax cells and dried into honey. Bees find food by sight and smell, and a worker that finds a rich patch of flowers returns and performs the waggle dance. The angle of the dance points to the sun and the length shows the distance. A single bee visits hundreds of flowers on one trip. Many fruits and vegetables grow better when bees are nearby.\n\nA healthy hive needs water, shelter and flowers through the season. Beekeepers check the hive for mites and disease, and they treat varroa mites when levels are too high. In autumn they may leave extra honey so the colony has enough food until spring. Some beekeepers move hives to orchards so the bees can pollinate the trees. Gardeners can help by planting flowers that bloom early in spring and late in autumn. A shallow dish of water with a few floating twigs gives thirsty bees a safe place to land and drink.",
  },
  {
    id: 'bench-sourdough',
    name: 'sourdough.txt',
    kind: 'txt',
    text: "Sourdough bread is made with flour, water, salt and a starter instead of shop yeast. A starter is a living culture of flour and water that holds wild yeast and helpful bacteria. Each time you bake, you feed the starter with fresh flour and water and let it bubble at room temperature. The food for the yeast is sugar from the flour. A starter kept in the fridge needs feeding once a week; a starter on the counter needs feeding every day. If a starter is not fed, it loses power and the bread stays flat. A healthy starter smells sour and sweet, never like paint.\n\nThe dough then rests and rises for several hours while fermentation creates gas and flavor. The wild yeast makes carbon dioxide that lifts the dough, and the bacteria make mild acids that give the sour taste. A long cool rest in the fridge makes the crumb more open and the crust darker. Bakers use a bowl of water on the worktop to keep the dough soft and stop a dry skin from forming. Stretch and fold the dough every half hour during the first part of the rise. The dough is ready when it looks puffy and a small piece floats in water.\n\nBakers shape the loaf, score the top with a sharp blade and bake it in a very hot oven with steam. The steam keeps the crust soft for the first minutes so the loaf can grow, then the dry hot air bakes the crust brown. A heavy pot with a lid holds the steam and gives a round, high loaf. Let the bread cool for at least an hour before slicing, because the inside is still setting. Store the loaf cut side down on a board to keep the crumb soft. Toast or a warm oven can bring back a crisp crust on the second day.",
  },
  {
    id: 'bench-olive-oil',
    name: 'olive-oil.txt',
    kind: 'txt',
    text: "Olive oil is made by pressing ripe olives until the oil and water separate. Extra virgin olive oil comes from the first cold pressing and has the lowest acidity. It keeps more polyphenols and a fresh grassy flavor than refined oil. An acidity level below 0.8 percent is a common mark of good quality. Olives are picked in autumn and pressed within a day or two so the oil stays fresh. A bitter or peppery taste in the throat is a sign of fresh oil, not a fault. Light olive oil and pomace oil are made with heat or chemicals and have less flavor.\n\nThe oil is best stored in a dark glass or metal bottle, away from light, heat and air, because these things make it turn rancid. A cool cupboard next to the stove is a bad place; a dark cabinet is better. An open bottle left in the sun can go stale in a few weeks. A tightly closed cap keeps air out between uses. Olive oil can be kept for about two years, and the date on the label shows when it was bottled. For daily cooking, pour the oil you need into a small bottle and refill it from a large tin kept in the dark.\n\nUse extra virgin oil for salads and for cooking at medium heat. It is also a good oil for baking cakes and for making pesto with basil, garlic and nuts. Very high heat on an empty pan can burn the oil, so add food soon after the oil goes in. A spoon of olive oil on vegetables helps the body take in vitamins that need fat. Prices vary widely, and an expensive bottle is not always better than a farm oil from the local market. Buy small bottles if you use oil slowly so that every jar stays fresh.",
  },
  {
    id: 'bench-recycling',
    name: 'recycling.txt',
    kind: 'txt',
    text: "Recycling turns used paper, glass, plastic and metal into new products. Paper is shredded and mixed with water into pulp, then pressed and dried into new sheets. Newspapers are often turned into new newsprint, while cardboard boxes become new boxes. Glass and metal can be melted and shaped again many times without losing quality. Old glass jars become new jars, and steel cans can become parts of cars. Plastic is harder, because each type melts at a different heat. Plastic bottles with a number 1 or 2 on the bottom are the easiest to recycle into new bottles or textiles. Collectors sort the mixed bin into these groups before sale.\n\nRinse jars and cans and empty food from plastic bottles so the material stays clean. Wet paper or dirty food containers spoil whole batches, and this problem is called contamination. Keep cardboard dry and flat to save space in the bin. Do not put films, straws or broken glass in with the bottle collection, because they jam the sorting machines. Labels on tins and bottles should be peeled off when they come away easily. Batteries and old phones belong in a shop collection point, not in the bin for household recycling, because they can start fires.\n\nBuying products with less packaging and reusing bags and bottles lower the waste that goes to landfill. Shop owners and makers also play a part, because they choose the box, bag and bottle for each product. In many towns garden waste is collected separately and turned into compost. Old clothes can be handed to a charity shop or put in a fabric bank for new fibres. Much of the waste in a landfill comes from food, so planning meals and storing leftovers well can make the biggest difference. A simple rule helps: refuse what you do not need, reuse what you have, and recycle what is left.",
  },
  {
    id: 'bench-moon',
    name: 'moon.md',
    kind: 'md',
    text: "# The Moon\n\nThe Moon is the natural satellite of the Earth and moves around us in an orbit that takes about 27 days. The same side always faces the Earth because the Moon turns once for each orbit. Its gravity pulls on the oceans and makes the tides rise and fall each day. The Moon has no air and no water on its surface, only dust and rock. Its weak pull cannot hold an atmosphere, so there is no wind and no sound. The Sun lights the surface for about fourteen days and then night lasts about fourteen days. Daytime on the Moon can reach 120 degrees, while the night falls below minus 170 degrees.\n\nThe changing shapes we see in the sky are called lunar phases, from new moon to full moon. A full moon happens when the Sun lights the whole side that faces us. A new moon is hidden beside the Sun and cannot be seen from the ground. In the first quarter we see half of the bright side, and a gibbous moon looks almost full. The phases repeat every 29.5 days, so a month of the calendar follows the Moon. The shadows on the Moon are sharp and dark because there is no air to soften the sunlight.\n\nThe Moon's gravity is about one sixth of the gravity on Earth, so objects weigh less there. Rock samples brought home show the Moon is very old, about 4.5 billion years. Twelve people walked on the Moon between 1969 and 1972 in the Apollo program. Some astronomers believe the Moon formed when a large object hit the young Earth and threw rock into orbit. Today several countries and private companies plan new trips to land robots near the poles, where ice may hide in deep craters. A landing on the Moon is hard because there is no air to slow a parachute.",
  },
];

const SOLAR_CELLS = 'Solar panels turn sunlight into electricity with photovoltaic cells.';
const SOLAR_INVERTER =
  'The inverter changes direct current from the panels into alternating current for the home.';
const SOLAR_BATTERY =
  'A home battery stores extra solar power for the evening and for short power cuts.';
const CAR_BATTERY =
  'The battery stores energy in lithium cells and is charged at home from a wall socket or at a public fast charger.';
const CAR_RANGE =
  'Range drops in cold weather and at high speed, because the battery works slower and cabin heating uses power.';
const CAR_COLD =
  'the battery works slower and cabin heating uses power';
const SLEEP_INSOMNIA =
  'Insomnia is the habit of lying awake for a long time before falling asleep or waking too early.';
const SLEEP_MELATONIN =
  'Melatonin is a hormone that helps the body prepare for sleep, and some people take a small dose to adjust their clock.';
const SLEEP_CAFFEINE =
  'Caffeine late in the day can keep you awake, and alcohol may help you fall asleep but it breaks deep sleep later.';
const SLEEP_WAKE_EARLY = 'wake at three in the morning and cannot return to sleep';
const COMPOST_BASE =
  'Compost is made from garden and kitchen waste that breaks down into a dark rich soil.';
const COMPOST_MIX =
  'A good compost pile needs a mix of brown material, such as dry leaves and cardboard, and green material, such as grass clippings and vegetable peels.';
const COMPOST_TRENCH =
  'In a small garden you can dig kitchen scraps straight into a trench and cover them with soil.';
const BEES_POLLEN =
  'pollen sticks to their bodies and pollinates the plants, which helps fruit and seeds form.';
const BEES_FRUIT = 'Many fruits and vegetables grow better when bees are nearby.';
const SOURDOUGH_STARTER =
  'A starter is a living culture of flour and water that holds wild yeast and helpful bacteria.';
const SOURDOUGH_FERMENT =
  'The dough then rests and rises for several hours while fermentation creates gas and flavor.';
const OLIVE_ACIDITY =
  'Extra virgin olive oil comes from the first cold pressing and has the lowest acidity.';
const OLIVE_STORAGE =
  'The oil is best stored in a dark glass or metal bottle, away from light, heat and air, because these things make it turn rancid.';
const MOON_TIDES =
  'Its gravity pulls on the oceans and makes the tides rise and fall each day.';
const MOON_PHASES =
  'The changing shapes we see in the sky are called lunar phases, from new moon to full moon.';
const MOON_ROCKS = 'Rock samples brought home show the Moon is very old, about 4.5 billion years.';
const RECYCLING_BASE =
  'Recycling turns used paper, glass, plastic and metal into new products.';
const RECYCLING_CONTAMINATION =
  'Wet paper or dirty food containers spoil whole batches, and this problem is called contamination.';
const RECYCLING_LANDFILL =
  'Buying products with less packaging and reusing bags and bottles lower the waste that goes to landfill.';

export const BENCHMARK_QUERIES: BenchmarkQuery[] = [
  // Exact keyword queries: the query uses words that appear in the target chunks.
  {
    id: 'k1',
    query: 'photovoltaic inverter kilowatt',
    category: 'keyword',
    relevant: [
      { snippet: SOLAR_CELLS, grade: 2 },
      { snippet: SOLAR_INVERTER, grade: 1 },
    ],
  },
  {
    id: 'k2',
    query: 'sourdough starter fermentation',
    category: 'keyword',
    relevant: [
      { snippet: SOURDOUGH_STARTER, grade: 2 },
      { snippet: SOURDOUGH_FERMENT, grade: 1 },
    ],
  },
  {
    id: 'k3',
    query: 'insomnia melatonin sleep',
    category: 'keyword',
    relevant: [
      { snippet: SLEEP_INSOMNIA, grade: 2 },
      { snippet: SLEEP_MELATONIN, grade: 1 },
    ],
  },
  {
    id: 'k4',
    query: 'electric car battery charging range cold weather',
    category: 'keyword',
    relevant: [
      { snippet: CAR_RANGE, grade: 2 },
      { snippet: CAR_BATTERY, grade: 1 },
      { snippet: CAR_COLD, grade: 1 },
    ],
  },
  {
    id: 'k5',
    query: 'tides lunar phases orbit gravity',
    category: 'keyword',
    relevant: [
      { snippet: MOON_TIDES, grade: 2 },
      { snippet: MOON_PHASES, grade: 1 },
    ],
  },

  // Paraphrases: the question asks for the same idea in other words.
  {
    id: 'p1',
    query: 'how do rooftop panels make household electricity from sunshine',
    category: 'paraphrase',
    relevant: [{ snippet: SOLAR_CELLS, grade: 2 }],
  },
  {
    id: 'p2',
    query: 'why can I not stay asleep and wake up too early in the morning',
    category: 'paraphrase',
    relevant: [
      { snippet: SLEEP_INSOMNIA, grade: 2 },
      { snippet: SLEEP_WAKE_EARLY, grade: 1 },
    ],
  },
  {
    id: 'p3',
    query: 'how does a baker get a loaf to grow with wild yeast',
    category: 'paraphrase',
    relevant: [
      { snippet: SOURDOUGH_FERMENT, grade: 2 },
      { snippet: SOURDOUGH_STARTER, grade: 1 },
    ],
  },
  {
    id: 'p4',
    query: 'how do insects help flowers make fruit and seeds',
    category: 'paraphrase',
    relevant: [
      { snippet: BEES_POLLEN, grade: 2 },
      { snippet: BEES_FRUIT, grade: 1 },
    ],
  },
  {
    id: 'p5',
    query: 'how can kitchen peels and cut grass turn into soil for the garden',
    category: 'paraphrase',
    relevant: [
      { snippet: COMPOST_MIX, grade: 2 },
      { snippet: COMPOST_BASE, grade: 1 },
      { snippet: COMPOST_TRENCH, grade: 1 },
    ],
  },

  // Mixed queries: important words plus a broader description.
  {
    id: 'm1',
    query: 'olive oil dark glass bottle storage acidity rancid',
    category: 'mixed',
    relevant: [
      { snippet: OLIVE_STORAGE, grade: 2 },
      { snippet: OLIVE_ACIDITY, grade: 1 },
    ],
  },
  {
    id: 'm2',
    query: 'solar home battery inverter power cut evening',
    category: 'mixed',
    relevant: [
      { snippet: SOLAR_BATTERY, grade: 2 },
      { snippet: SOLAR_INVERTER, grade: 1 },
    ],
  },
  {
    id: 'm3',
    query: 'sleep melatonin caffeine insomnia habits bedroom',
    category: 'mixed',
    relevant: [
      { snippet: SLEEP_CAFFEINE, grade: 2 },
      { snippet: SLEEP_MELATONIN, grade: 1 },
      { snippet: SLEEP_INSOMNIA, grade: 1 },
    ],
  },
  {
    id: 'm4',
    query: 'recycling contamination food containers landfill packaging',
    category: 'mixed',
    relevant: [
      { snippet: RECYCLING_CONTAMINATION, grade: 2 },
      { snippet: RECYCLING_BASE, grade: 1 },
      { snippet: RECYCLING_LANDFILL, grade: 1 },
    ],
  },
  {
    id: 'm5',
    query: 'moon orbit gravity tides lunar phases rock samples',
    category: 'mixed',
    relevant: [
      { snippet: MOON_TIDES, grade: 2 },
      { snippet: MOON_PHASES, grade: 1 },
      { snippet: MOON_ROCKS, grade: 1 },
    ],
  },
];
