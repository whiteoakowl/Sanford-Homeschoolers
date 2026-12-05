-- A real request: "Class colors. The teal color should be more teal. The
-- greens, purple, blue and pink should have a distinct lighter and darker
-- version for each color. Still [want a] grey, add a red." Moves classes
-- (and archived schedules) from the old palette colors that changed onto
-- their new shades (utils/classSchedule.js COLOR_PALETTE), and carries the
-- class color key's labels (app_settings 'class_color_key', keyed by
-- upper-case hex) across with them.
update classes set color = case upper(color)
  when '#86D1A3' then '#4CAF68'
  when '#7BD2C6' then '#26B5A8'
  when '#7CBBF0' then '#A8D4F7'
  when '#93A4F0' then '#5B93E0'
  when '#B79BEA' then '#CDB8F3'
  when '#DE93E0' then '#9B74DB'
  when '#F291BE' then '#E46AA6'
  else color end
where upper(color) in ('#86D1A3', '#7BD2C6', '#7CBBF0', '#93A4F0', '#B79BEA', '#DE93E0', '#F291BE');

update class_schedule_archives set color = case upper(color)
  when '#86D1A3' then '#4CAF68'
  when '#7BD2C6' then '#26B5A8'
  when '#7CBBF0' then '#A8D4F7'
  when '#93A4F0' then '#5B93E0'
  when '#B79BEA' then '#CDB8F3'
  when '#DE93E0' then '#9B74DB'
  when '#F291BE' then '#E46AA6'
  else color end
where upper(color) in ('#86D1A3', '#7BD2C6', '#7CBBF0', '#93A4F0', '#B79BEA', '#DE93E0', '#F291BE');

update app_settings set value =
  replace(replace(replace(replace(replace(replace(replace(value,
    '"#86D1A3"', '"#4CAF68"'),
    '"#7BD2C6"', '"#26B5A8"'),
    '"#7CBBF0"', '"#A8D4F7"'),
    '"#93A4F0"', '"#5B93E0"'),
    '"#B79BEA"', '"#CDB8F3"'),
    '"#DE93E0"', '"#9B74DB"'),
    '"#F291BE"', '"#E46AA6"')
where key = 'class_color_key';
