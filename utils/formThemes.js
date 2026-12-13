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
// the title over it is drawn in white. width/height: the picture's own
// size, so the header keeps its exact shape (nothing cropped).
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

const THEME_BANNERS = [
  B("art_books", "Art & Books", "school", '#2563eb', 741, 114),
  B("story_time", "Story Time", "school", '#1d6fb8', 741, 100),
  B("science_lab", "Science Lab", "school", '#1d4ed8', 741, 112),
  B("arts_crafts", "Arts & Crafts", "school", '#c0306a', 741, 101),
  B("helping_hands", "Helping Hands", "community", '#c2410c', 741, 95),
  B("donation_drive", "Donation Drive", "community", '#b45309', 741, 101),
  B("community_together", "Community Together", "community", '#1d6fb8', 741, 92),
  B("kindness_handshake", "Kindness Handshake", "community", '#1d6fb8', 741, 101),
  B("halloween_moon_ghosts", "Halloween Moon & Ghosts", "halloween", '#c2410c', 533, 196),
  B("little_witches", "Little Witches", "halloween", '#6b21a8', 533, 196),
  B("witches_cat", "Witches & Black Cat", "halloween", '#6b21a8', 533, 198, true),
  B("pumpkins_ghosts", "Pumpkins & Ghosts", "halloween", '#b03625', 533, 198, true),
  B("witch_sunset", "Witch Silhouettes at Sunset", "halloween", '#b25a10', 533, 197, true),
  B("mystical_moon", "Witches Under the Moon", "halloween", '#4338ca', 533, 197, true),
  B("halloween", "Happy Halloween", "halloween", '#ba5209', 359, 105),
  B("halloween_sunset", "Halloween Sunset", "halloween", '#c2410c', 363, 102),
  B("autumn_frame", "Autumn Leaves Frame", "fall", '#a65b1b', 533, 196),
  B("autumn_sunshine", "Autumn Sunshine", "fall", '#b45309', 533, 196),
  B("fall_harvest", "Fall Harvest", "fall", '#ab5b21', 352, 122),
  B("pumpkin_patch", "Pumpkin Patch", "fall", '#b2510f', 352, 120),
  B("pumpkin_spice", "Pumpkin Spice", "fall", '#9f5b04', 361, 99),
  B("thanksgiving", "Thanksgiving Cornucopia", "fall", '#ca3c10', 360, 99),
  B("harvest_pumpkins", "Harvest Pumpkins", "fall", '#b0550b', 363, 104),
  B("autumn_leaves", "Autumn Leaves", "fall", '#aa5f0e', 362, 98),
  B("apple_harvest", "Apple Harvest", "fall", '#b91c1c', 741, 82),
  B("apple_orchard", "Apple Orchard", "fall", '#b91c1c', 741, 82),
  B("snowman_friends", "Snowman Friends", "winter", '#327b85', 352, 122),
  B("snowman_trio", "Snowman Trio", "winter", '#2d7b8a', 353, 122),
  B("snowy_pines", "Snowy Pines", "winter", '#327c85', 352, 120),
  B("holiday_gifts", "Holiday Gifts", "winter", '#a94040', 353, 120),
  B("winter_wonderland", "Winter Snowflakes", "winter", '#1f72ad', 360, 105),
  B("christmas", "Christmas Ornaments", "winter", '#b91c1c', 361, 105),
  B("blue_snowflakes", "Blue Snowflakes", "winter", '#3d74a4', 362, 102),
  B("christmas_trees", "Christmas Trees", "winter", '#166534', 366, 102),
  B("valentines", "Valentine Hearts", "holidays", '#db1a39', 361, 105),
  B("fourth_of_july", "Stars & Stripes", "holidays", '#073f84', 361, 105),
  B("st_patricks", "St. Patrick's Day", "holidays", '#1a7a16', 360, 105),
  B("easter_joy", "Easter Eggs", "holidays", '#c2459b', 361, 105),
  B("pink_hearts", "Pink Hearts", "holidays", '#de173d', 361, 99),
  B("dia_de_muertos", "Día de Muertos", "holidays", '#b94c13', 359, 99, true),
  B("watercolor_hearts", "Watercolor Hearts", "holidays", '#e10a0e', 364, 102),
  B("lucky_clover", "Lucky Clover", "holidays", '#15803d', 364, 104),
  B("easter_meadow", "Easter Meadow", "holidays", '#7c3aed', 362, 104),
  B("fireworks", "Fireworks & Flags", "holidays", '#0a0f80', 366, 104),
  B("new_years", "New Year's Eve", "celebrations", '#8a6a1a', 361, 101, true),
  B("birthday_party", "Birthday Balloons", "celebrations", '#7c3aed', 360, 101),
  B("graduation", "Graduation", "celebrations", '#1e3a8a', 361, 101),
  B("wedding", "Wedding Rings", "celebrations", '#8a6d2f', 359, 101),
  B("baby_shower", "Baby Feet", "celebrations", '#1374b9', 361, 97),
  B("tea_party", "Pink Tea Party", "celebrations", '#bb4d44', 360, 97),
  B("floral_tea", "Floral Tea Party", "celebrations", '#b8506e', 361, 97),
  B("fiesta", "Fiesta", "celebrations", '#d6336c', 359, 84),
  B("graduation_night", "Graduation Night", "celebrations", '#2759a3', 363, 98),
  B("party_confetti", "Party Confetti", "celebrations", '#db2777', 364, 97),
  B("baby_steps", "Baby Steps", "celebrations", '#2e759e', 362, 97),
  B("wedding_roses", "Wedding Roses", "celebrations", '#8a6d2f', 366, 97),
  B("afternoon_tea", "Afternoon Tea", "celebrations", '#cd3613', 363, 97),
  B("spring", "Spring Tulips", "spring", '#c2416f', 359, 105),
  B("summer", "Beach Day", "spring", '#127591', 359, 97),
  B("botanical_herbs", "Garden Party", "spring", '#3f7d20', 360, 96),
  B("sunflower_fields", "Sunflower Fields", "spring", '#a16207', 364, 98),
  B("spring_garden", "Spring Garden", "spring", '#bc4c10', 366, 98),
  B("tropical_beach", "Tropical Beach", "spring", '#137a91', 366, 98),
  B("tropical_luau", "Tropical Luau", "spring", '#c2410c', 363, 98),
  B("garden_gate", "Garden Gate", "spring", '#3f7d20', 364, 97),
  B("forest_woodland", "Camping Adventure", "outdoors", '#2f6b3a', 361, 96),
  B("spa_self_care", "Spa & Self Care", "outdoors", '#4d7c0f', 364, 98),
  B("mountain_camp", "Mountain Camp", "outdoors", '#2f6b3a', 362, 98),
  B("travel", "Travel the World", "outdoors", '#1d6fb8', 362, 97),
  B("world_landmarks", "World Landmarks", "outdoors", '#1d6fb8', 741, 122),
  B("flags_world", "Flags of the World", "outdoors", '#1d6fb8', 741, 117),
  B("evergreen_forest", "Evergreen Forest", "outdoors", '#2f6b3a', 741, 94),
  B("globe_luggage", "Globe & Luggage", "outdoors", '#1d6fb8', 741, 124),
  B("wonders_world", "Wonders of the World", "outdoors", '#1d6fb8', 741, 118),
  B("woodland_friends", "Woodland Friends", "outdoors", '#9a4a12', 741, 93),
  B("space_adventure", "Outer Space", "kids", '#061e52', 361, 96, true),
  B("mermaid_dreams", "Mermaid Dreams", "kids", '#127b91', 359, 96),
  B("unicorn_magic", "Unicorn Magic", "kids", '#7540bf', 361, 86),
  B("princess", "Princess Castle", "kids", '#cf306a', 360, 86),
  B("superhero", "Superhero City", "kids", '#da2006', 361, 86, true),
  B("galaxy", "Galaxy Rockets", "kids", '#052259', 366, 97, true),
  B("dinosaur_roar", "Dinosaur Roar", "kids", '#3f6212', 363, 97),
  B("under_the_sea", "Under the Sea", "kids", '#067b8b', 364, 92),
  B("rainbow_unicorn", "Rainbow Unicorn", "kids", '#9333ea', 362, 92),
  B("candy_land", "Candy Land", "kids", '#de1735', 366, 92),
  B("comic_hero", "Comic Hero", "kids", '#006dce', 363, 92),
  B("sports", "Sports Fan", "fun", '#c2410c', 359, 86),
  B("music_festival", "Music Notes", "fun", '#66368d', 361, 84),
  B("movie_night", "Movie Night", "fun", '#3e4fa2', 360, 84),
  B("masquerade_ball", "Masquerade", "fun", '#6b21a8', 361, 84, true),
  B("all_star_sports", "All-Star Sports", "fun", '#c73804', 364, 95),
  B("melody", "Melody", "fun", '#6d28d9', 362, 95),
  B("cinema_night", "Cinema Night", "fun", '#06387f', 366, 95, true),
  B("mardi_gras", "Mardi Gras", "fun", '#6b21a8', 363, 95, true),
];

// Old theme keys with no picture of their own.
const LEGACY_THEME_KEYS = { back_to_school: 'art_books' };

module.exports = { THEME_BANNERS, THEME_CATEGORIES, LEGACY_THEME_KEYS };
