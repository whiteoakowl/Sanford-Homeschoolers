-- A real request: "Class colors. The teal color should be more teal. The
-- greens, purple, blue and pink should have a distinct lighter and darker
-- version for each color. Still [want a] grey, add a red." and "The colors
-- should still be mostly pastel." Moves classes
-- (and archived schedules) from the old palette colors that changed onto
-- their new shades (utils/classSchedule.js COLOR_PALETTE), and carries the
-- class color key's labels (app_settings 'class_color_key', keyed by
-- upper-case hex) across with them.
update classes set color = case upper(color)
  when '#B8DE7A' then '#C9E9A0'
  when '#86D1A3' then '#93CF94'
  when '#7BD2C6' then '#66C4C2'
  when '#7CBBF0' then '#BFE0FA'
  when '#93A4F0' then '#8DB8EE'
  when '#B79BEA' then '#DCCDF6'
  when '#DE93E0' then '#B49BE6'
  when '#F291BE' then '#EE9CC4'
  else color end
where upper(color) in ('#B8DE7A', '#86D1A3', '#7BD2C6', '#7CBBF0', '#93A4F0', '#B79BEA', '#DE93E0', '#F291BE');

update class_schedule_archives set color = case upper(color)
  when '#B8DE7A' then '#C9E9A0'
  when '#86D1A3' then '#93CF94'
  when '#7BD2C6' then '#66C4C2'
  when '#7CBBF0' then '#BFE0FA'
  when '#93A4F0' then '#8DB8EE'
  when '#B79BEA' then '#DCCDF6'
  when '#DE93E0' then '#B49BE6'
  when '#F291BE' then '#EE9CC4'
  else color end
where upper(color) in ('#B8DE7A', '#86D1A3', '#7BD2C6', '#7CBBF0', '#93A4F0', '#B79BEA', '#DE93E0', '#F291BE');

update app_settings set value =
  replace(replace(replace(replace(replace(replace(replace(replace(value,
    '"#B8DE7A"', '"#C9E9A0"'),
    '"#86D1A3"', '"#93CF94"'),
    '"#7BD2C6"', '"#66C4C2"'),
    '"#7CBBF0"', '"#BFE0FA"'),
    '"#93A4F0"', '"#8DB8EE"'),
    '"#B79BEA"', '"#DCCDF6"'),
    '"#DE93E0"', '"#B49BE6"'),
    '"#F291BE"', '"#EE9CC4"')
where key = 'class_color_key';
