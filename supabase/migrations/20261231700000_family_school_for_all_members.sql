-- A real request: "Make sure all member have homeschool management portal
-- access. This should automatically be on everyone's account, except
-- students." Family School Management comes with the 'parent' role, so
-- every login whose member isn't a student gets that role. Runs on every
-- boot (name >= 20261231110000) and is safe to repeat; utils/portalAuth.js's
-- own rolesForAccount also restores it at sign-in.
insert into member_account_roles (member_account_id, role_id)
select ma.id, r.id
  from member_accounts ma
  join members m on m.id = ma.member_id
  cross join roles r
 where r.key = 'parent' and m.member_type <> 'student'
on conflict do nothing;
