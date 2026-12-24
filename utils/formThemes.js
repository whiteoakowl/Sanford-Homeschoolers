// Theme header pictures for custom forms and events - the exact banner
// templates from the owner's three reference sheets (a real request:
// "For events and custom forms the themes should simply be a header
// block for the event or form. These are the exact templates that
// should be used."). Each one is a picture in public/img/themes/<key>.jpg,
// drawn as a header block across the top of the form / event page with
// the title over its open middle.
//
// primaryColor: the button/accent color picked to match the picture
// (still editable per form). dark: the middle of the picture is dark, so
// the title over it is drawn in white. width/height: every picture is
// exactly 800 x 200 (a real request: "Change all of the themes for events
// and custom forms to these images. They must all be the same exact
// size") - each cut from the owner's banner sheets with its sample label
// taken out so the form / event title sits there instead.
//
// A fourth sheet added School & Learning, Community & Service, travel,
// apple and forest banners ("Add these themes to events and forms").
//
// Generated from the reference crops - keys from the old emoji themes
// were kept on their closest picture so saved forms/events carry over.
const B = (key, label, category, primaryColor, width, height, dark = false) => ({
  key,
  label,
  category,
  image: `/img/themes/${key}.jpg`,
  primaryColor,
  width,
  height,
  dark,
});

const THEME_CATEGORIES = [
  { key: 'events', label: "Event Banners" },
  { key: 'school', label: "School & Learning" },
  { key: 'community', label: "Community & Service" },
  { key: 'halloween', label: "Halloween" },
  { key: 'fall', label: "Fall & Thanksgiving" },
  { key: 'winter', label: "Winter & Christmas" },
  { key: 'holidays', label: "Holidays" },
  { key: 'celebrations', label: "Parties & Celebrations" },
  { key: 'spring', label: "Spring & Summer" },
  { key: 'outdoors', label: "Outdoors & Travel" },
  { key: 'kids', label: "Kids & Fantasy" },
  { key: 'fun', label: "Music, Movies & Sports" },
];

// A real request: "Upload these event photos as stock image choices for
// events", then "The event banners should have the event title on them."
// Six event banners cut from the owner's sheet with their sample words
// taken out, so the event's own title sits in the open space (titleSide
// says where); the title is drawn in bold white like the owner's sheet
// (eventPic: true).
const E = (key, label, primaryColor, titleSide, dark = true) => ({ ...B(key, label, 'events', primaryColor, 800, 200, dark), eventPic: true, titleSide });

const THEME_BANNERS = [
  E("international_day", "International Day", '#1d4ed8', 'right'),
  E("science_fair", "Science Fair", '#15803d', 'center'),
  E("talent_show", "Talent Show", '#6b21a8', 'right'),
  E("nature_field_trip", "Nature Field Trip", '#15803d', 'right'),
  E("art_workshop", "Art Workshop", '#1d4ed8', 'right', false),
  E("harvest_festival", "Harvest Festival", '#c2410c', 'right'),
  B("art_books", "Art & Books", "school", '#2563eb', 800, 200),
  B("story_time", "Story Time", "school", '#1d6fb8', 800, 200),
  B("science_lab", "Science Lab", "school", '#1d4ed8', 800, 200),
  B("arts_crafts", "Arts & Crafts", "school", '#c0306a', 800, 200),
  B("community_service", "Community & Service", "community", '#c2410c', 800, 200),
  B("helping_hands", "Helping Hands", "community", '#c2410c', 800, 200),
  B("donation_drive", "Donation Drive", "community", '#b45309', 800, 200),
  B("community_together", "Community Together", "community", '#1d6fb8', 800, 200),
  B("kindness_handshake", "Kindness", "community", '#1d6fb8', 800, 200),
  B("halloween_moon_ghosts", "Halloween Moon & Ghosts", "halloween", '#c2410c', 800, 200, true),
  B("little_witches", "Little Witches", "halloween", '#6b21a8', 800, 200, true),
  B("witches_cat", "Witches & Black Cats", "halloween", '#6b21a8', 800, 200, true),
  B("pumpkins_ghosts", "Pumpkins & Ghosts", "halloween", '#b03625', 800, 200),
  B("mystical_moon", "Witches Under the Moon", "halloween", '#4338ca', 800, 200, true),
  B("halloween", "Happy Halloween", "halloween", '#ba5209', 800, 200),
  B("halloween_sunset", "Halloween Sunset", "halloween", '#c2410c', 800, 200),
  B("fall_thanksgiving", "Fall & Thanksgiving", "fall", '#b45309', 800, 200),
  B("autumn_frame", "Autumn Leaves Frame", "fall", '#a65b1b', 800, 200),
  B("autumn_sunshine", "Autumn Sunshine", "fall", '#b45309', 800, 200),
  B("pumpkin_patch", "Pumpkin Patch", "fall", '#b2510f', 800, 200),
  B("pumpkin_spice", "Pumpkin Spice", "fall", '#9f5b04', 800, 200),
  B("harvest_pumpkins", "Harvest Pumpkins", "fall", '#b0550b', 800, 200),
  B("autumn_leaves", "Autumn Leaves", "fall", '#aa5f0e', 800, 200),
  B("fall_harvest", "Fall Harvest", "fall", '#ab5b21', 800, 200),
  B("thanksgiving", "Thanksgiving Cornucopia", "fall", '#ca3c10', 800, 200),
  B("winter_christmas", "Winter & Christmas", "winter", '#1f72ad', 800, 200),
  B("snowman_friends", "Snowman Friends", "winter", '#327b85', 800, 200),
  B("snowman_trio", "Snowman Trio", "winter", '#2d7b8a', 800, 200),
  B("snowy_pines", "Snowman Pines", "winter", '#327c85', 800, 200),
  B("holiday_gifts", "Holiday Gifts", "winter", '#a94040', 800, 200),
  B("winter_wonderland", "Winter Snowflakes", "winter", '#1f72ad', 800, 200),
  B("christmas_trees", "Christmas Trees", "winter", '#166534', 800, 200),
  B("christmas", "Christmas Ornaments", "winter", '#b91c1c', 800, 200),
  B("blue_snowflakes", "Blue Snowflakes", "winter", '#3d74a4', 800, 200),
  B("christmas_magic", "Christmas Magic", "winter", '#b91c1c', 800, 200),
  B("christmas_cheer", "Christmas Cheer", "winter", '#166534', 800, 200),
  B("valentines", "Valentine Hearts", "holidays", '#db1a39', 800, 200),
  B("watercolor_hearts", "Watercolor Hearts", "holidays", '#e10a0e', 800, 200),
  B("lucky_clover", "Lucky Clover", "holidays", '#15803d', 800, 200),
  B("easter_meadow", "Easter Meadow", "holidays", '#7c3aed', 800, 200),
  B("easter_joy", "Easter Eggs", "holidays", '#c2459b', 800, 200),
  B("pink_hearts", "Pink Hearts", "holidays", '#de173d', 800, 200),
  B("dia_de_muertos", "Día de Muertos", "holidays", '#b94c13', 800, 200, true),
  B("st_patricks", "St. Patrick's Day", "holidays", '#1a7a16', 800, 200),
  B("fourth_of_july", "Stars & Stripes", "holidays", '#073f84', 800, 200),
  B("fireworks", "Fireworks & Flags", "holidays", '#0a0f80', 800, 200, true),
  B("mothers_day", "Mother's Day", "holidays", '#c0306a', 800, 200),
  B("fathers_day", "Father's Day", "holidays", '#1d4ed8', 800, 200),
  B("graduation", "Graduation", "celebrations", '#1e3a8a', 800, 200),
  B("wedding", "Wedding Rings", "celebrations", '#8a6d2f', 800, 200),
  B("birthday_party", "Birthday Balloons", "celebrations", '#7c3aed', 800, 200),
  B("tea_party", "Pink Tea Party", "celebrations", '#bb4d44', 800, 200),
  B("floral_tea", "Floral Tea Party", "celebrations", '#b8506e', 800, 200),
  B("graduation_night", "Graduation Night", "celebrations", '#2759a3', 800, 200, true),
  B("party_confetti", "Party Confetti", "celebrations", '#db2777', 800, 200),
  B("sunflower_fields", "Summer Fields", "spring", '#a16207', 800, 200),
  B("spring_garden", "Spring Garden", "spring", '#bc4c10', 800, 200),
  B("tropical_beach", "Tropical Beach", "spring", '#137a91', 800, 200),
  B("spring", "Spring & Summer", "spring", '#c2416f', 800, 200),
  B("summer", "Beach Day", "spring", '#127591', 800, 200),
  B("beach_party", "Beach Party", "spring", '#127591', 800, 200),
  B("botanical_herbs", "Garden Party", "spring", '#3f7d20', 800, 200),
  B("forest_woodland", "Camping Adventure", "outdoors", '#2f6b3a', 800, 200),
  B("spa_self_care", "Spa & Self Care", "outdoors", '#4d7c0f', 800, 200),
  B("mountain_camp", "Mountain Camp", "outdoors", '#2f6b3a', 800, 200),
  B("travel", "Travel the World", "outdoors", '#1d6fb8', 800, 200),
  B("world_landmarks", "World Landmarks", "outdoors", '#1d6fb8', 800, 200),
  B("flags_world", "Flags of the World", "outdoors", '#1d6fb8', 800, 200),
  B("woodland_friends", "Woodland Friends", "outdoors", '#9a4a12', 800, 200),
  B("princess", "Princess Castle", "kids", '#cf306a', 800, 200),
  B("superhero", "Superhero City", "kids", '#da2006', 800, 200),
  B("galaxy", "Galaxy Rockets", "kids", '#052259', 800, 200, true),
  B("dinosaur_roar", "Dinosaur Roar", "kids", '#3f6212', 800, 200),
  B("under_the_sea", "Under the Sea", "kids", '#067b8b', 800, 200),
  B("rainbow_unicorn", "Rainbow Unicorn", "kids", '#9333ea', 800, 200),
  B("candy_land", "Candy Land", "kids", '#de1735', 800, 200),
  B("comic_hero", "Comic Hero", "kids", '#006dce', 800, 200),
  B("music_festival", "Music Notes", "fun", '#66368d', 800, 200),
  B("movie_night", "Movie Night", "fun", '#3e4fa2', 800, 200, true),
  B("sports", "Sports Fan", "fun", '#c2410c', 800, 200),
  B("masquerade_ball", "Masquerade", "fun", '#6b21a8', 800, 200, true),
  B("all_star_sports", "All Star Sports", "fun", '#c73804', 800, 200),
  B("melody", "Melody", "fun", '#6d28d9', 800, 200),
  B("cinema_night", "Cinema Night", "fun", '#06387f', 800, 200, true),
  B("sports_galore", "Sports Galore", "fun", '#c2410c', 800, 200),
];

// Old theme keys with no picture of their own now - saved forms and
// events that used one show the closest current picture.
const LEGACY_THEME_KEYS = {
  back_to_school: 'art_books',
  witch_sunset: 'halloween_sunset',
  apple_harvest: 'fall_harvest',
  apple_orchard: 'fall_harvest',
  new_years: 'party_confetti',
  baby_shower: 'birthday_party',
  fiesta: 'party_confetti',
  baby_steps: 'birthday_party',
  wedding_roses: 'wedding',
  afternoon_tea: 'tea_party',
  tropical_luau: 'tropical_beach',
  garden_gate: 'botanical_herbs',
  evergreen_forest: 'mountain_camp',
  globe_luggage: 'travel',
  wonders_world: 'world_landmarks',
  space_adventure: 'galaxy',
  mermaid_dreams: 'under_the_sea',
  unicorn_magic: 'rainbow_unicorn',
  mardi_gras: 'masquerade_ball',
};

module.exports = { THEME_BANNERS, THEME_CATEGORIES, LEGACY_THEME_KEYS };
