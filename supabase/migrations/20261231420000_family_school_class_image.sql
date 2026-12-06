-- A real request: "Be able to upload a photo to family classes in family
-- school management portal." Stored in the same private family-school
-- attachments bucket as the school logo.
alter table family_school_classes add column if not exists image_key text;
alter table family_school_classes add column if not exists image_mime text;
