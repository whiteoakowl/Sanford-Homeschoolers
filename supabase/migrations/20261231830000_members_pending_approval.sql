-- A real request: "When people request membership they should not be able
-- to log in to the website until their membership is approved. They will
-- not have access to anything until membership is approved." A family
-- that self-registers is saved inactive and pending_approval until a Main
-- Admin approves the request (utils/membershipApprovals.js), so it shows
-- up nowhere but Members > Membership Requests - not on any member list,
-- schedule, roster or log, and not under Archive either.
alter table members add column if not exists pending_approval boolean not null default false;

-- Families already waiting: a login still pending, none ever approved,
-- and nothing on file yet (no class, staff spot or invoice).
update members m set active = 0, pending_approval = true
where m.active = 1
  and exists (
    select 1 from member_accounts ma join members pm on pm.id = ma.member_id
    where ma.status = 'pending' and (pm.id = m.id or (m.family_id is not null and pm.family_id = m.family_id))
  )
  and not exists (
    select 1 from member_accounts ma join members pm on pm.id = ma.member_id
    where ma.status in ('active', 'suspended') and (pm.id = m.id or (m.family_id is not null and pm.family_id = m.family_id))
  )
  and not exists (
    select 1 from members fm
    where (fm.id = m.id or (m.family_id is not null and fm.family_id = m.family_id))
      and (
        exists (select 1 from class_enrollments ce where ce.student_id = fm.id)
        or exists (select 1 from class_staff cs where cs.member_id = fm.id)
        or exists (select 1 from payment_charges pc where pc.member_id = fm.id)
      )
  );
