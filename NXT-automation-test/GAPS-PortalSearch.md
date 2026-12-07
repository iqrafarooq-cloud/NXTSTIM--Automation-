# Portal Search - open app findings

Measured live on staging, 2026-11-05, admin account. Each finding is asserted as correct behaviour by
`features/Parallel/PortalSearch/PortalSearch.feature` and is EXPECTED TO FAIL until the app is fixed.
Do not relax an assertion to make the suite green.

## 1. Invoices does not trim the search term, and spaces alone crash it

- **Spaces only** (`"     "`) is sent as-is: `GET /api/invoices/list?...&searchTerm=%20%20%20%20%20&searchAttribute=clinicId`
  is answered **HTTP 500**, and the grid shows "Nothing here yet." instead of the full list.
  Scenario: `Verify that a search of only spaces lists every Invoices record`.
- **Spaces around a value** change the result: Clinic Name `hfgvc` finds invoice 1260, `"   hfgvc   "`
  is sent untrimmed and finds nothing. (A padded Clinic ID still matched during recon, so only the
  text fields are affected.) Scenario: `Verify that leading and trailing spaces do not change the Invoices search results`.
- Every other module (Patients, Monitoring, Clinics, Users, Roles) trims the term: spaces only behave
  exactly like an empty search, and spaces around a value return the same records.

## 2. Roles: "_" lists records that do not contain "_"

Searching Roles for `_` lists 11 roles - the system roles (Billing Admin, Billing Officer, Elevated
Supervisor, Executive Admin, ...). None of them shows `_` in its name or description. The search
appears to match a hidden internal key (e.g. `billing_admin`). To the user it is a search returning
results that do not contain what they typed. Every other special character on every module is
matched literally. Scenario: `Verify that the admin can search the Roles list by Role Name with special characters`.

## 3. Users, Clinic Supervisor and Clinic Nurses: Phone Number only matches the formatted number

The clinic detail view's Supervisor and Nurses tabs behave like the Users list (all three list
user accounts): Supervisor `+1 (111) 111-1111` is not found by `1111111`. Scenarios:
`... the Clinic > Supervisor search by every Search By field` and `... the Clinic > Nurses search by
every Search By field` (the "Phone No." row; every other field passes).

| Module | Stored phone | Term | Found |
|---|---|---|---|
| Users | `+1 (310) 564-8721` | `564-8721` / `(310) 564-8721` | 355 users |
| Users | `+1 (310) 564-8721` | `5648721` / `3105648721` | **0** |
| Patients | `+1 (555) 123-4567` | `1234567` / `5551234567` | yes (5263 / 5226) |

Patients and Monitoring match a phone search on its digits; Users matches only the exact formatted
text, so a user who types the number without brackets and dashes finds nobody. The scenario derives
its term as the last seven digits of the reference user's phone, as on the other modules. Scenario:
`Verify that the admin can search the Users list by every Search By field` (the "Phone Number" row;
the other six Users fields pass).

## 4. Patient > Patient Tags and User > Login History do not trim the search term either

Measured 2026-11-05 (the request is sent exactly as typed, HTTP 200):

| Surface | Plain term | Padded term | Spaces only |
|---|---|---|---|
| Patient detail > Patient Tags, Tag Name | `Unenrolled` -> 1 | `"   Unenrolled   "` -> **0** | **0** (an empty search lists 4) |
| User detail > Login History, Country | `PK` -> 23 | `"   PK   "` -> **0** | **0** (an empty search lists 28) |

Unlike Invoices they do not error - they just find nothing. Scenarios: the "leading and trailing
spaces" and "search of only spaces" rows for both surfaces.

## 5. Patient > Communications: "-" and "," are ignored by the Communication Type search

Searching Communication Type for `-` or `,` returns every communication the patient has (140 of
140, all "External Audio Call"), none containing the character. Every other special character finds
nothing, as it should. Scenario: `... the Patient > Communications search by Communication Type with
special characters`.

## Observed, not asserted

- The admin's OWN user detail Communication tab answers `403 Forbidden`
  (`GET /api/users/<own id>/communications`) and shows "Nothing here yet." - the tab is offered but
  cannot load. The User > Communication search is therefore exercised on the Nurse's record.
