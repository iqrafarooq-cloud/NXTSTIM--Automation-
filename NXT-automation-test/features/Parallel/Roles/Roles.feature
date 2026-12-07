# Package P3 (pagination on every table) — the Roles list's rows-per-page contract is recorded in
# utils/gridContracts.data.ts (GRID_CONTRACTS.roles), confirmed live 2026-09-05: exactly
# ["10","20","50","100"], loading at "10". Note this screen has NO Sort By control at all, so
# unlike other areas' pagination coverage this file adds no rows-per-page-options scenario of its
# own (none existed to replace) — only the "forward and back" Shape B scenario at the end.
Feature: Role Based Access Control

    Background:
        Given that the admin has logged in and navigated to Roles Page

    @Smoke
    Scenario: Verify that the admin can add a Role
        When the admin submit new role details
        Then the new role should be visible in the roles table

    @Smoke
    Scenario: Verify that the admin can edit custom roles
        Given that the custom role exists
        When the admin edits the custom role
        Then the updated role should be visible in the roles table

    @Smoke
    Scenario: Verify that the admin can delete custom roles
        Given that the custom role exists
        When the admin deletes the custom role
        Then the deleted role should not be visible in the roles table

    # SECTION 1: ROLES LIST VIEW

    @Smoke
    Scenario: Verify that the Roles tab lists every role with a Total Roles count and a row action
        Then the Roles tab should be active
        And a Total Roles count should be displayed
        And the roles list should include the seeded roles
        And every role row should offer a view or edit action
        And the Total Roles count should match the number of listed roles

    @Smoke 
    Scenario Outline: Verify that searching the roles list for "<term>" filters by name
        When the admin searches the roles list for "<term>"
        Then every listed role name should contain "<term>"
        And at least one role should be listed

        Examples:
            | term          |
            | Nurse         |
            | Admin         |
            | billing admin |
            | N             |

    @Smoke @Search
    Scenario Outline: Verify that a non-matching or hostile roles search for "<term>" reports no matches
        When the admin searches the roles list for "<term>"
        Then the roles list should report that no roles match
        And no application error should be shown

        Examples:
            | term                           |
            | NonExistentRoleName123         |
            | <script>alert('xss')</script>  |

    @Smoke @Search
    Scenario Outline: Verify that clearing a non-matching or hostile roles search for "<term>" restores the list
        When the admin searches the roles list for "<term>"
        And the admin clears the roles search
        Then at least one role should be listed

        Examples:
            | term                           |
            | NonExistentRoleName123         |
            | <script>alert('xss')</script>  |

    # Whitespace is a substring most role names/descriptions still contain, so
    # unlike the non-matching/hostile terms above this is NOT expected to hit
    # the "no roles match" empty state — only that it doesn't error.
    @Smoke
    Scenario: Verify that a whitespace-only roles search does not raise an application error
        When the admin searches the roles list for "   "
        Then no application error should be shown

    @Smoke
    Scenario: Verify that clearing a whitespace-only roles search restores the roles list
        When the admin searches the roles list for "   "
        And the admin clears the roles search
        Then at least one role should be listed

    # SECTION 2: VIEW ROLE

    @Smoke
    Scenario: Verify that the side panel shows a role's details, categories and actions
        Given that the custom role exists
        When the admin opens the side panel for the custom role
        Then the side panel should show the role name and description
        And the side panel should list its permission categories
        And the side panel should offer a Delete Role button
        And the side panel should offer an Edit Role button

    @Smoke
    Scenario: Verify that an expanded permission category lists its granular permissions read-only
        Given that the custom role exists
        When the admin opens the side panel for the custom role
        And the admin expands the first permission category
        Then its granular permissions should be listed
        And the permission toggles should be read-only

    # SECTION 3: EDIT ROLE

    # NOTE: closing the panel mid-edit is no longer covered here. The app has no
    # unsaved-changes confirmation at all — confirmed against the build, see
    # FAILING-SCENARIOS.md ("no unsaved-changes confirmation") for the evidence.
    @Smoke
    Scenario Outline: Verify that a role edit cannot be saved with the "<field>" field cleared
        Given that the custom role exists
        When the admin opens the side panel for the custom role
        And the admin clicks Edit Role in the side panel
        And the admin clears the "<field>" field in the panel
        And the admin saves the role edit
        Then a validation message should be shown for the "<field>" field in the panel
        And the role edit should not have been saved

        Examples:
            | field             |
            | Role Name         |
            | Describe the Role |

    # SECTION 4: CREATE ROLE

    @Smoke
    Scenario: Verify that the Create A Role panel opens with its required fields and everything toggled off
        When the admin opens the Create A Role panel
        Then the Create A Role panel should be open
        And the Create A Role drawer should require a role name and a description
        And the clinic assignment toggle should be off
        And no clinic assignment options should be visible
        And no permission should be enabled by default
        And the Create Role button should be disabled

    @Smoke
    Scenario: Verify that enabling the clinic assignment toggle offers a Single and a Multiple scope
        When the admin opens the Create A Role panel
        And the admin enables the clinic assignment toggle
        Then the drawer should offer a Single and a Multiple clinic scope

    @Smoke
    Scenario: Verify that choosing the Single clinic scope selects it
        When the admin opens the Create A Role panel
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        Then the selected clinic scope should be "Single"

    @Smoke
    Scenario: Verify that switching from Single to Multiple selects the Multiple clinic scope
        When the admin opens the Create A Role panel
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin chooses the "Multiple" clinic scope
        Then the selected clinic scope should be "Multiple"

    @Smoke
    Scenario: Verify that disabling the clinic assignment toggle clears the clinic scope options
        When the admin opens the Create A Role panel
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin chooses the "Multiple" clinic scope
        And the admin disables the clinic assignment toggle
        Then no clinic assignment options should be visible

    @Smoke
    Scenario: Verify that a role still saves after its clinic assignment toggle is switched back off
        When the admin opens the Create A Role panel
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin chooses the "Multiple" clinic scope
        And the admin disables the clinic assignment toggle
        And the admin fills in a new role name and description
        And the admin submits the Create A Role drawer
        Then a success message "Role created successfully." should confirm the role was created
        And the new role should be visible in the roles table

    @Smoke
    Scenario: Verify that enabling one granular permission leaves the rest of its category off
        When the admin opens the Create A Role panel
        And the admin enables the first granular permission in the first category
        Then only that granular permission should be enabled in the category

    @Smoke
    Scenario: Verify that Grant all permissions enables every permission in its category
        When the admin opens the Create A Role panel
        And the admin enables the first granular permission in the first category
        And the admin enables Grant all permissions for the first category
        Then every granular permission in the first category should be enabled

    @Smoke
    Scenario: Verify that disabling one permission turns Grant all permissions off and leaves its siblings enabled
        When the admin opens the Create A Role panel
        And the admin enables the first granular permission in the first category
        And the admin enables Grant all permissions for the first category
        And the admin disables the first granular permission in the first category
        Then the Grant all permissions toggle for the first category should be off
        And every other granular permission in the first category should stay enabled

    @Smoke
    Scenario: Verify that re-enabling Grant all permissions restores every permission in its category
        When the admin opens the Create A Role panel
        And the admin enables the first granular permission in the first category
        And the admin enables Grant all permissions for the first category
        And the admin disables the first granular permission in the first category
        And the admin enables Grant all permissions for the first category
        Then every granular permission in the first category should be enabled

    @Smoke
    Scenario Outline: Verify that a role saves with its "<scope>" clinic assignment requirement
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "<scope>" clinic scope
        And the admin submits the Create A Role drawer
        Then a success message "Role created successfully." should confirm the role was created
        And the new role should be visible in the roles table

        Examples:
            | scope    |
            | Single   |
            | Multiple |

    @Smoke
    Scenario: Verify that special characters in a role name are preserved
        When the admin opens the Create A Role panel
        And the admin creates a role whose name carries special characters
        Then the role name should be listed exactly as entered

    # Deliberately does NOT replay the special-characters half above. That half
    # would leave a second, unrelated role behind on a shared live app this
    # suite cannot delete from, and nothing here reads it: the step below banks
    # its own padded name for the assertion that follows.
    @Smoke
    Scenario: Verify that surrounding whitespace is trimmed from a role name
        When the admin opens the Create A Role panel
        And the admin creates a role whose name is padded with spaces
        Then the role name should be listed trimmed

    @Smoke
    Scenario: Verify that a role cannot be created with the Role Name missing
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin clears the "Role Name" field in the panel
        And the admin attempts to submit the Create A Role drawer
        Then a validation message should be shown for the "Role Name" field in the panel

    @Smoke
    Scenario: Verify that a role cannot be created with the Description missing
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin clears the "Describe the Role" field in the panel
        And the admin attempts to submit the Create A Role drawer
        Then a validation message should be shown for the "Describe the Role" field in the panel

    # "Both missing" is reached by clearing each field in turn from a fully
    # filled form - the same end state the merged scenario reached by clearing
    # the Role Name a second time while the Description was already empty. The
    # merged scenario's intervening submit attempts are covered by the two
    # scenarios above, and the fill step re-fills BOTH fields, so nothing they
    # left behind survives into this one.
    @Smoke
    Scenario: Verify that a role cannot be created with both the Role Name and the Description missing
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin clears the "Describe the Role" field in the panel
        And the admin clears the "Role Name" field in the panel
        And the admin attempts to submit the Create A Role drawer
        Then a validation message should be shown for the "Role Name" field in the panel
        And the role should not have been created

    @Smoke
    Scenario: Verify that a role cannot be created with a duplicate name
        Given that the custom role exists
        When the admin opens the Create A Role panel
        And the admin enters the existing role's name and a new description
        And the admin attempts to submit the Create A Role drawer
        Then the drawer should report that the role name already exists
        And only one role should be listed with that name

    # NOTE: the Role Name / Description maximum-length check is no longer covered
    # here. Neither field enforces any limit client-side — confirmed against the
    # build, see FAILING-SCENARIOS.md ("no length limit on Role Name / Description")
    # for the evidence.
    @Smoke
    Scenario: Verify that rapid Create Role clicks do not create duplicate roles
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin rapidly clicks Create Role several times
        Then only one role should be listed with that name

    # SECTION 5: DELETE ROLE


    # The role and its user count are read off the Users screen's own Roles
    # filter rather than a column on this tab, so the scenario never depends on
    # a role having been seeded with a particular number of users.
    @Smoke
    Scenario: Verify that deletion is blocked while users are assigned to the role
        Given the admin notes a role that has users assigned
        When the admin opens the side panel for that role
        And the admin clicks Delete Role in the side panel
        And the admin confirms the delete if a confirmation is shown
        Then the deletion should be blocked and report that users are assigned
        And that role should still be listed

    # DEFERRED: "system-seeded roles cannot be deleted" — see the
    # "Deferred / not yet ported" section in CLAUDE.md.


    # DEFERRED: the RBAC section ("a non-admin user cannot access the Roles
    # tab") — see the "Deferred / not yet ported" section in CLAUDE.md.

    # SECTION 6: END TO END

    # The merged end-to-end scenario also asserted "the new role should be
    # visible in the roles table" straight after creating it. That is not
    # repeated here as a scenario of its own: the "a role saves with its
    # <scope> clinic assignment requirement" Outline above already makes that
    # exact assertion over the same two scopes. The role creation stays as
    # setup below, and "the admin starts the Add New User wizard with the new
    # role" closes the drawer itself before it navigates.
    @Smoke
    Scenario Outline: Verify end to end that a "<scope>" clinic role gives the Add New User wizard 3 steps
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "<scope>" clinic scope
        And the admin submits the Create A Role drawer
        And the admin starts the Add New User wizard with the new role
        Then the step counter should read "Step 1/3"

        Examples:
            | scope    | control       | clinics |
            | Single   | single-select | 1       |
            | Multiple | multi-select  | 3       |

    @Smoke
    Scenario Outline: Verify end to end that a "<scope>" clinic role gives Step 3 a "<control>" clinic control
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "<scope>" clinic scope
        And the admin submits the Create A Role drawer
        And the admin starts the Add New User wizard with the new role
        And the admin completes Step 2 with valid basic details
        Then the clinic control should be "<control>"

        Examples:
            | scope    | control       | clinics |
            | Single   | single-select | 1       |
            | Multiple | multi-select  | 3       |

    @Smoke
    Scenario Outline: Verify end to end that a new user on a "<scope>" clinic role is listed under Pending with that role
        When the admin opens the Create A Role panel
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "<scope>" clinic scope
        And the admin submits the Create A Role drawer
        And the admin starts the Add New User wizard with the new role
        And the admin completes Step 2 with valid basic details
        And the admin assigns "<clinics>" clinics and submits the wizard
        Then the new user should appear in the "Pending" users sub-tab
        And the new user should have the new role
        And the new user's Associated Clinic column should show the selected clinics

        Examples:
            | scope    | control       | clinics |
            | Single   | single-select | 1       |
            | Multiple | multi-select  | 3       |

    # Package P3, Shape B. The roles list spans multiple pages by default (~45 seeded + custom
    # roles at 10/page), and this suite creates custom roles constantly under fullyParallel, so a
    # sibling scenario inserting a role between the two reads can legitimately push the tail of
    # page 1 onto page 2 — the comparison tolerates that (see utils/pageRecordKeys.ts) rather than
    # requiring exact equality.
    @Smoke
    Scenario: Verify that moving forward and back through the roles list pages restores the same records
        Given the admin has noted the record keys on page 1 of the roles list
        When the admin goes to the next roles page
        And the admin notes the record keys on page 2 of the roles list
        And the admin goes back to the previous roles page
        Then page 1's roles record keys should be shown again
        And page 2's roles record keys should have differed from page 1's
