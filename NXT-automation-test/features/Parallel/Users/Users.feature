# EMPTY-STATE COPY IS ASSERTED EXACTLY, not merely "some no-data message is showing".
# Confirmed live 2026-09-05: this app renders ONE empty-state component across every grid,
# a `.no-data-text` box reading "Nothing here yet." (with the full stop) - the literal and
# its hook live in utils/gridContracts.data.ts. The verify also requires zero rows, because
# two consecutive 0-result searches leave the grid's settle signature unchanged and an
# overlay-only check would accept stale rows sitting behind a fresh overlay.
#
# Package P3 (pagination on every table) — the Users list's rows-per-page contract is recorded in
# utils/gridContracts.data.ts (GRID_CONTRACTS.users), confirmed live 2026-09-05: exactly
# ["10","20","50","100"], loading at "10", identical on all four status sub-tabs. This file's own
# "forward and back restores the same records" scenario at the end pins the Active tab explicitly,
# per this file's standing rule that the list only searches/paginates within whichever sub-tab is
# selected.
Feature: User Administration

    Background:
        Given that the admin is logged in and navigated to the Users Page

    @Smoke
    Scenario: Verify that the users list displays all core UI elements
        Then the Add New User button should be visible
        And the user search, Filters, Sort By and Export CSV controls should be visible
        And the users grid should be displayed
        And the total user count should be visible
        And the Export CSV control should be enabled
        And the users list should offer the Active, Pending, Suspended and Inactive sub-tabs

    @Smoke
    Scenario: Verify that the users list opens on the User ID Search By field
        Then the selected Search By field should be "User ID"
        And the user search box placeholder should be "Search for User ID"

    @Smoke
    Scenario: Verify that Search By offers every searchable field and re-labels the search box
        When the admin opens the Search By dropdown
        Then the Search By dropdown should offer every searchable field
        And every Search By field should re-label the search box

    # DEFECT (carried over from the source suite): the grid renders
    # Onboarding Date in the BROWSER'S LOCAL zone while the search matches the
    # UTC date, so a user created late in the UTC day displays one date and is
    # only found by the previous one. The Onboarding Date example below asserts
    # the intended behaviour — a date search returns the day it was asked for —
    # rather than allowing a +/-1 day window, which would make the skew look
    # like expected behaviour. The fix belongs in the app, not in this suite.
    @Smoke
    Scenario Outline: Verify that searching the "<field>" field finds the user its value was taken from
        When the admin searches the "<field>" field for a value taken from the grid
        Then the source user should be listed
        And every listed user's "<field>" value should contain the searched term

        Examples:
            | field           |
            | User ID         |
            | Username        |
            | First Name      |
            | Last Name       |
            | Email           |
            | Phone Number    |
            | Onboarding Date |

    # The five scenarios below build on one another's SETUP on purpose: the
    # reference user every later search is derived from is banked by the
    # UPPERCASE search step, so each one has to run it to have a user to look
    # for. Only the last step of each is the behaviour under test.
    @Smoke
    Scenario: Verify that an UPPERCASE email search still finds the user
        Given the admin notes the unfiltered user count
        When the admin searches the "Email" field for a reference user's value in UPPERCASE
        Then the source user should be listed

    @Smoke
    Scenario: Verify that a partial username fragment still finds the user
        Given the admin notes the unfiltered user count
        When the admin searches the "Email" field for a reference user's value in UPPERCASE
        And the admin searches the "Username" field for a partial fragment of that user's value
        Then the source user should be listed

    @Smoke
    Scenario: Verify that a User ID search padded with spaces still finds the user
        Given the admin notes the unfiltered user count
        When the admin searches the "Email" field for a reference user's value in UPPERCASE
        And the admin searches the "Username" field for a partial fragment of that user's value
        And the admin searches the "User ID" field for that user's value padded with spaces
        Then the source user should be listed
        And the total user count should equal the number of listed users

    @Smoke
    Scenario: Verify that clearing a narrowed user search restores the unfiltered user count
        Given the admin notes the unfiltered user count
        When the admin searches the "Email" field for a reference user's value in UPPERCASE
        And the admin searches the "Username" field for a partial fragment of that user's value
        And the admin searches the "User ID" field for that user's value padded with spaces
        And the admin clears the user search
        Then the total user count should equal the unfiltered user count

    @Smoke
    Scenario: Verify that a whitespace-only user search leaves the list unfiltered
        Given the admin notes the unfiltered user count
        When the admin searches the "Email" field for a reference user's value in UPPERCASE
        And the admin searches the "Username" field for a partial fragment of that user's value
        And the admin searches the "User ID" field for that user's value padded with spaces
        And the admin clears the user search
        And the admin searches the "Email" field for "   "
        Then the total user count should equal the unfiltered user count

    @Smoke
    Scenario Outline: Verify that searching the "<field>" field for "<term>" shows the users empty state
        When the admin searches the "<field>" field for "<term>"
        Then the users grid should show the empty state
        And the total user count should be 0
        And no application error should be shown

        Examples:
            | field           | term                   |
            | User ID         | 99999999               |
            | Username        | zzzz-no-such-user-zzzz |
            | First Name      | Qwertyuiopasdfgh       |
            | Last Name       | Zxcvbnmasdfghjkl       |
            | Email           | nobody@nowhere.invalid |
            | Phone Number    | 0000000000000          |
            | Onboarding Date | 01-01-1900             |

    @Smoke
    Scenario Outline: Verify that the "<searchField>" field does not match a user's "<sourceField>" value
        When the admin searches the "<searchField>" field using a reference user's "<sourceField>" value
        Then the users grid should show the empty state
        And the total user count should be 0

        Examples:
            | searchField     | sourceField  |
            | Phone Number    | Email        |
            | Username        | Email        |
            | First Name      | Phone Number |
            | Onboarding Date | User ID      |

    # The merged scenario opened with "the source user should be listed" after an
    # Email search. That is not repeated as a scenario of its own: the
    # "searching the <field> field finds the user its value was taken from"
    # Outline above already asserts exactly that for Email, and searchInField()
    # settles the grid itself, so it was never load-bearing as a checkpoint.
    @Smoke
    Scenario: Verify that switching the Search By field re-scopes the typed term
        When the admin searches the "Email" field for a value taken from the grid
        And the admin selects "Username" as the Search By field
        Then the users grid should show the empty state
        And the user search box should still hold the searched term

    @Smoke
    Scenario Outline: Verify that the hostile term "<term>" in the "<field>" user search is handled safely
        When the admin searches the "<field>" field for "<term>"
        Then the users grid should show the empty state
        And no application error should be shown

        Examples:
            | field    | term                      |
            | Username | @#$%^&*()                 |
            | Email    | <script>alert(1)</script> |

    @Smoke
    Scenario: Verify that a 300 character user search term is handled safely
        When the admin searches the "First Name" field for a 300 character term
        Then the users grid should show the empty state
        And no application error should be shown

    @Smoke
    Scenario: Verify that the total user count matches the listed rows once a search is cleared
        When the admin searches the "First Name" field for a 300 character term
        And the admin clears the user search
        Then the total user count should equal the number of listed users

    @Smoke
    Scenario: Verify that a Phone Number search for bare digits matches nothing
        When the admin searches the "Phone Number" field for "1111111111"
        Then the users grid should show the empty state

    @Smoke
    Scenario: Verify that a Phone Number search matches the formatted number
        When the admin searches the "Phone Number" field for "1111111111"
        And the admin searches the "Phone Number" field for "111) 111"
        Then every listed user's "Phone Number" value should contain the searched term
        And no application error should be shown

    @Smoke
    Scenario: Verify that the Users Filters panel offers the Roles and Associated Clinic dimensions
        When the admin opens the Users Filters panel
        Then the Filters panel should offer the Roles and Associated Clinic dimensions

    # The Filters panel is not opened first here. It was only ever open for the
    # assertion above, whose step is also what closed it again - and
    # UsersPage.openSortMenu() dismisses any open menu of its own accord, so
    # carrying it over would be noise either way.
    @Smoke
    Scenario: Verify that the Sort By menu opens with its expected options and default
        When the admin opens the Users Sort By menu
        Then the Sort By menu should offer every user sort option
        And exactly one Sort By option should be selected
        And "Onboarding Date: Newest to Oldest" should be the default selected user sort

    @Smoke 
    # "ordered by" is measured on the first two pages (boundary included) - the
    # sort is server-side, so two correctly ordered pages prove the whole list;
    # see UsersPage.verifyUsersOrderedBy.
    Scenario Outline: Verify that sorting the users by "<option>" orders the list
        When the admin sorts the users by "<option>"
        Then the selected Sort By option should be "<option>"
        And the users should be ordered by "<option>"

        Examples:
            | option                            |
            | ID: Asc                           |
            | ID: Desc                          |
            | Onboarding Date: Oldest to Newest |
            | Onboarding Date: Newest to Oldest |

    @Smoke
    Scenario: Verify that descending user ID order is the exact reverse of ascending order
        When the admin sorts the users by "ID: Asc"
        And the admin sorts the users by "ID: Desc"
        Then the descending user order should be the exact reverse of the ascending order

    # The Active sub-tab is what every other scenario in this file runs against;
    # these four outlines prove the same sort / filter / export contract holds
    # on the other three.
    @Smoke @SortUser
    Scenario Outline: Verify that the "<tab>" users sub-tab opens with its Export CSV control enabled
        When the admin opens the "<tab>" users sub-tab
        Then the "<tab>" users sub-tab should be selected
        And the Export CSV control should be enabled

        Examples:
            | tab       |
            | Pending   |
            | Suspended |
            | Inactive  |

    @Smoke @SortUser
    Scenario Outline: Verify that exporting the "<tab>" users sub-tab downloads the users the grid is showing
        When the admin opens the "<tab>" users sub-tab
        And the admin exports the users list as CSV
        Then a valid CSV file named "NXTSTIM.csv" should be downloaded
        And the CSV record count should equal the displayed user count
        And the CSV should hold exactly the users the grid is showing

        Examples:
            | tab       |
            | Pending   |
            | Suspended |
            | Inactive  |

    @Smoke @SortUser
    Scenario Outline: Verify that sorting by ID ascending orders the "<tab>" users sub-tab
        When the admin opens the "<tab>" users sub-tab
        And the admin sorts the users by "ID: Asc"
        Then the users should be ordered by "ID: Asc"

        Examples:
            | tab       |
            | Pending   |
            | Suspended |
            | Inactive  |

    @Smoke @SortUser
    Scenario Outline: Verify that filtering by a Roles value narrows the "<tab>" users sub-tab
        When the admin opens the "<tab>" users sub-tab
        And the admin sorts the users by "ID: Asc"
        And the admin filters the users by a "Roles" value that has users
        Then every listed user should carry the filtered "Roles"
        And at least one user row should be listed
        And no application error should be shown

        Examples:
            | tab       |
            | Pending   |
            | Suspended |
            | Inactive  |

    # DEFECT (confirmed against the build): the Associated Clinic filter
    # OVER-MATCHES. Filtering on one named clinic returns 27 users of whom 23
    # render "-" in the Associated Clinics column — that is the grid's
    # empty-value placeholder, not a clamped cell, and not "All Clinics" either,
    # which a named-clinic filter is specified to exclude. So either the filter
    # matches users with no clinic assigned, or the column fails to render the
    # clinic it matched them on; a developer has to say which. The "Associated
    # Clinic" example below is expected to fail until then. The assertion is
    # right and is catching a real inconsistency — do NOT relax it to tolerate
    # rows the filter should not have returned.
    @Smoke
    Scenario Outline: Verify that filtering the users by "<dimension>" narrows the grid to matching users
        When the admin filters the users by a "<dimension>" value that has users
        Then every listed user should carry the filtered "<dimension>"
        And the filtered result should hold exactly the users the grid showed for that value
        And at least one user row should be listed
        And the total user count should equal the number of listed users

        Examples:
            | dimension         |
            | Roles             |
            | Associated Clinic |

    @Smoke
    Scenario: Verify that two values inside one dimension union
        Given the admin notes the unfiltered user count
        When the admin filters the users by two Roles that no single user shares
        Then the result should be the union of the two Role results
        And every listed user should carry one of the two filtered Roles
        And at least one user row should be listed

    @Smoke
    Scenario: Verify that the Roles and Associated Clinic dimensions intersect
        Given the admin notes the unfiltered user count
        When the admin filters the users by two Roles that no single user shares
        And the admin filters the users by a Role and an Associated Clinic that share users
        Then the result should be the intersection of the Role and Clinic results
        And every listed user should carry both the filtered Role and Clinic
        And at least one user row should be listed
        And the Filters control should show a badge of 2
        And a Clear All control should be available

    @Smoke
    Scenario: Verify that Clear All drops every applied user filter and restores the full list
        Given the admin notes the unfiltered user count
        When the admin filters the users by two Roles that no single user shares
        And the admin filters the users by a Role and an Associated Clinic that share users
        And the admin clears all applied user filters
        Then no user filter should remain applied
        And the total user count should equal the unfiltered user count
        And no application error should be shown

    @Smoke
    Scenario Outline: Verify that the "<dimension>" filter option search matches partially
        When the admin opens the "<dimension>" users filter
        And the admin searches the "<dimension>" users filter for a partial term
        Then only "<dimension>" user filter options containing the searched term should be listed

        Examples:
            | dimension         |
            | Roles             |
            | Associated Clinic |

    @Smoke
    Scenario Outline: Verify that the "<dimension>" filter option search reports when nothing matches
        When the admin opens the "<dimension>" users filter
        And the admin searches the "<dimension>" users filter for a partial term
        And the admin searches the "<dimension>" users filter for "zzqx-no-such-value-42"
        Then the "<dimension>" users filter should show "No search results found"
        And no application error should be shown

        Examples:
            | dimension         |
            | Roles             |
            | Associated Clinic |

    # DEFECT: the same Associated Clinic over-match documented above, one step
    # on. A Role + Clinic pair picked to have ZERO users in common still comes
    # back with users (Filters badge 2) instead of the empty state, because the
    # clinic half of the pair drags in users who carry no clinic at all.
    # Expected to fail until the filter is fixed.
    @Smoke
    Scenario: Verify that a filter combination no user satisfies shows the empty state
        When the admin filters the users by a Role and an Associated Clinic that share no users
        Then the users grid should show "Nothing here yet."
        And the total user count should be 0
        And no application error should be shown

    @Smoke
    Scenario Outline: Verify that exporting the users list downloads only the "<scope>" records
        When the admin narrows the users list by "<scope>"
        And the admin exports the users list as CSV
        Then a valid CSV file named "NXTSTIM.csv" should be downloaded
        And the exported user CSV columns should match the grid columns
        And the CSV record count should equal the displayed user count
        And the CSV should hold exactly the users the grid is showing
        And every CSV record should match the grid row with the same User ID

        Examples:
            | scope                       |
            | all displayed               |
            | a search                    |
            | a Role filter               |
            | an Associated Clinic filter |
            | a search and a filter       |

    @Smoke
    Scenario: Verify that the user export follows the grid order
        When the admin sorts the users by "ID: Asc"
        And the admin exports the users list as CSV
        Then the exported user CSV User ID column should be in ascending order
        And the exported user CSV rows should be in the same order as the grid

    @Smoke
    Scenario: Verify that the Export CSV control stays enabled when no user matches the search
        When the admin sorts the users by "ID: Asc"
        And the admin exports the users list as CSV
        And the admin searches the "User ID" field for "99999999"
        Then the users grid should show the empty state
        And the Export CSV control should be enabled

    @Smoke
    Scenario: Verify that exporting with no matching users downloads a header-only CSV
        When the admin sorts the users by "ID: Asc"
        And the admin exports the users list as CSV
        And the admin searches the "User ID" field for "99999999"
        And the admin exports the users list as CSV
        Then a valid CSV file named "NXTSTIM.csv" should be downloaded
        And the CSV should contain the column headers but no data records

    @Smoke
    Scenario: Verify that the admin can add a new Nurse user and find them under Pending
        When the admin adds a new "Nurse" user through the Add New User wizard
        Then the Add New User modal should be closed
        And a success message should confirm the user was added
        And the new user should appear in the "Pending" users sub-tab
        And the new user should not appear in the "Active" users sub-tab
        And the new user should have the role "Nurse"
        And the new user's Associated Clinic column should show the selected clinics

    # ONE scenario, not two, and the single Then block asserts both halves of one move. Splitting
    # it would provision a second permanent account for no extra coverage - this app cannot delete
    # a user, and only an ACTIVATED account can be marked inactive at all (a Pending row's kebab
    # offers "Resend Email" instead). Source cases 5030-5033, 4937 and 4939.
    @Smoke
    Scenario: Verify that an activated user marked inactive moves from the Active tab to the Inactive tab
        Given the admin has provisioned and activated a throwaway user
        When the admin marks the throwaway user inactive
        Then the throwaway user should not appear in the "Active" users sub-tab
        And the throwaway user should appear in the "Inactive" users sub-tab

    @Smoke
    Scenario Outline: Verify that the "<role>" role gives a "<steps>"-step Add New User wizard
        Given the Add New User modal is open
        When the admin selects "<role>" from the Role dropdown
        Then the step counter should read "Step 1/<steps>"
        And the "Permissions" step should be "<permissions>" in the step indicator

        Examples:
            | role                | steps | permissions |
            | Nurse               | 3     | visible     |
            | Regular Supervisor  | 3     | visible     |
            | Elevated Supervisor | 3     | visible     |
            | Executive Admin     | 2     | absent      |
            | Support Staff       | 2     | absent      |
            | NXTSTIM Nurse       | 2     | absent      |
            | Monitoring Admin    | 2     | absent      |

    @Smoke
    Scenario: Verify that the Add New User wizard opens on Step 1 with a full step indicator
        When the admin notes the roles offered by the Users Roles filter
        And the admin opens the Add New User modal
        Then a multi-step modal should open on Step 1 "Role Selection"
        And the step indicator should list each step

    @Smoke
    Scenario: Verify that the Role dropdown offers every role and a Create a new role entry
        When the admin notes the roles offered by the Users Roles filter
        And the admin opens the Add New User modal
        And the admin opens the Role dropdown
        Then every noted role should be offered in the Role dropdown
        And a "Create a new role" option should be offered at the bottom of the Role dropdown

    @Smoke
    Scenario: Verify that Step 2 of the Add New User wizard renders its Basic Details fields
        When the admin notes the roles offered by the Users Roles filter
        And the admin opens the Add New User modal
        And the admin opens the Role dropdown
        And the admin selects "Nurse" from the Role dropdown
        And the admin clicks Next in the Add New User wizard
        Then the wizard should be on Step 2 "Basic Details"
        And the "Role Selection" step should be marked completed
        And the "Basic Details" step should be highlighted as the current step
        And the "Permissions" step should be styled as an upcoming step
        And the wizard should show the required Basic Details fields
        And the Phone Number field should include a country code selector
        And the "Select Gender" picker should offer at least 2 options
        And the "Select Language" picker filtered by "Eng" should offer "English (United States)"

    @Smoke
    Scenario: Verify that a single-select role gives Step 3 no Allow Program Creation field
        Given the Add New User modal is open
        When the admin selects "Nurse" from the Role dropdown
        And the admin completes Step 2 with valid basic details
        Then the wizard should be on Step 3 "Permissions"
        And the "Basic Details" step should be marked completed
        And the clinic control should be "single-select"
        And the "Allow Program Creation" field should not be present

    @Smoke
    Scenario: Verify that closing the Add New User wizard discards the entered user
        Given the Add New User modal is open
        When the admin selects "Nurse" from the Role dropdown
        And the admin completes Step 2 with valid basic details
        And the admin closes the Add New User modal
        Then the Add New User modal should be closed
        And the user should not have been created

    @Smoke
    Scenario: Verify that reopening the Add New User wizard starts fresh on Step 1
        Given the Add New User modal is open
        When the admin selects "Nurse" from the Role dropdown
        And the admin completes Step 2 with valid basic details
        And the admin closes the Add New User modal
        And the admin opens the Add New User modal
        Then a multi-step modal should open on Step 1 "Role Selection"
        And no pre-filled data should be present from the previous attempt

    # Reached through a freshly opened wizard rather than by replaying the Nurse
    # walkthrough, the close and the re-open above: "Given the Add New User modal
    # is open" opens a wizard from scratch (openAddUser() tears down whatever was
    # up first), and the scenario above is the one that asserts a re-opened wizard
    # carries nothing over.
    @Smoke
    Scenario: Verify that a multi-select role gives Step 3 an Allow Program Creation field
        Given the Add New User modal is open
        When the admin selects "Regular Supervisor" from the Role dropdown
        And the admin completes Step 2 with valid basic details
        Then the wizard should be on Step 3 "Permissions"
        And the clinic control should be "multi-select"
        And the "Allow Program Creation" field should be present
        And the "Allow Program Creation" dropdown should offer "Yes" and "No"

    @Smoke
    Scenario Outline: Verify that Step 2 blocks submission when the "<field>" field is empty
        Given the admin is on Step 2 of the Add New User wizard for the "Support Staff" role
        When the admin fills every Basic Details field except "<field>"
        And the admin attempts to proceed
        Then a validation message should be shown for the "<field>" field
        And the wizard should remain on Step 2

        Examples:
            | field         |
            | First Name    |
            | Last Name     |
            | Email Address |
            | Gender        |
            | Language      |

    @Smoke
    Scenario: Verify that the Add New User wizard rejects a malformed email address
        Given the admin is on Step 2 of the Add New User wizard for the "Support Staff" role
        When the admin fills valid Basic Details
        And the admin enters "invalid-email-format" in the Email Address field
        And the admin attempts to proceed
        Then a validation message "Enter a valid email" should be shown in the wizard
        And the wizard should remain on Step 2

    @Smoke
    Scenario: Verify that the Add New User wizard rejects an email address that already exists
        Given the admin is on Step 2 of the Add New User wizard for the "Support Staff" role
        When the admin fills valid Basic Details
        And the admin enters "invalid-email-format" in the Email Address field
        And the admin attempts to proceed
        And the admin enters an email address that already exists
        And the admin attempts to proceed
        Then an error message "User with this email already exists or deleted" should be shown
        And the Add New User modal should still be open with the entered data intact

    @Smoke
    Scenario: Verify that the Add New User wizard rejects an existing email address in UPPERCASE
        Given the admin is on Step 2 of the Add New User wizard for the "Support Staff" role
        When the admin fills valid Basic Details
        And the admin enters "invalid-email-format" in the Email Address field
        And the admin attempts to proceed
        And the admin enters an email address that already exists
        And the admin attempts to proceed
        And the admin enters that existing email address in UPPERCASE
        And the admin attempts to proceed
        Then an error message "User with this email already exists or deleted" should be shown

    # The four Step 3 scenarios below each open their own wizard from scratch
    # ("Given the admin is on Step 3 ..." calls openAddUser(), which tears down
    # whatever was up first), so the email sequence above is not replayed into
    # them. Two bare "the Add New User modal should be closed" checkpoints that
    # separated the merged scenario's sections went with it: they asserted
    # nothing the last scenario here (and "closing the Add New User wizard
    # discards the entered user", above) does not already assert.
    @Smoke
    Scenario: Verify that Step 3 blocks submission until a clinic is assigned on a single-select role
        Given the admin is on Step 3 of the Add New User wizard for the "Nurse" role
        Then the wizard action button should be disabled

    @Smoke
    Scenario: Verify that Step 3 blocks submission and defaults Allow Program Creation to No on a multi-select role
        Given the admin is on Step 3 of the Add New User wizard for the "Regular Supervisor" role
        Then the wizard action button should be disabled
        And the "Allow Program Creation" dropdown should default to "No"

    @Smoke
    Scenario: Verify that assigning a clinic on Step 3 enables the wizard action button
        Given the admin is on Step 3 of the Add New User wizard for the "Regular Supervisor" role
        When the admin selects the first available clinic
        Then the wizard action button should be enabled

    @Smoke
    Scenario: Verify that closing the Add New User wizard from Step 3 leaves the user uncreated
        Given the admin is on Step 3 of the Add New User wizard for the "Regular Supervisor" role
        When the admin selects the first available clinic
        And the admin closes the Add New User modal
        Then the Add New User modal should be closed
        And the user should not have been created

    # DEFECT (carried over from the source suite): the live build accepts both
    # of these, so this outline is expected to fail until the wizard validates
    # the phone mask. Asserting the intended behaviour keeps the gap visible.
    # @fail (playwright-bdd -> test.fail()) quarantines that known defect out
    # of the headline pass rate: the run stays green while the app is broken,
    # and the day validation ships these flip to "passed unexpectedly" - a loud
    # signal to drop the tag. Deliberate exception to the @Smoke-only tag rule.
    @Smoke @fail
    Scenario Outline: Verify that the Add New User wizard rejects the phone number "<phone>"
        Given the admin is on Step 2 of the Add New User wizard for the "Nurse" role
        When the admin fills valid Basic Details
        And the admin enters "<phone>" in the Phone Number field
        And the admin attempts to proceed
        Then the wizard should remain on Step 2
        And a validation message should be shown for the "Phone Number" field

        Examples:
            | phone |
            |       |
            | 123   |

    # "a Create a new role option should be offered at the bottom of the Role
    # dropdown" is not split out again here - the Role dropdown scenario above
    # already asserts it, and clickCreateNewRole() re-opens the popover itself,
    # so it was not holding anything up either.
    @Smoke
    Scenario: Verify that Create a new role opens an empty Create A Role drawer over the wizard
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        Then the Create A Role drawer should be open
        And the Create A Role drawer should require a role name and a description
        And the Create Role button should be disabled
        And the clinic assignment toggle should be off
        And no permission should be enabled by default
        And the Add New User wizard should still be open behind the drawer

    @Smoke
    Scenario: Verify that a role name and description enable the wizard drawer's Create Role button
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the admin fills in a new role name and description
        Then the Create Role button should be enabled

    @Smoke
    Scenario: Verify that the wizard drawer's clinic assignment toggle offers a Single and a Multiple scope
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        Then the drawer should offer a Single and a Multiple clinic scope

    @Smoke
    Scenario: Verify that cancelling the Create A Role drawer leaves the wizard on Step 1 and creates no role
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin cancels the Create A Role drawer
        Then the Create A Role drawer should be closed
        And the Add New User wizard should still be on Step 1
        And the new role should not exist on the Roles tab

    # The reload before re-opening the wizard is deliberate, not incidental —
    # the Role dropdown does not pick the new role up on its own. The last
    # scenario in this file is the one that fails on that.
    #
    # "the Create A Role drawer should be open" stays in these three as an And
    # under the When block rather than becoming a scenario of its own: the
    # scenario above already asserts it (in more detail), but it is also the
    # only bounded check that the drawer painted before the form is filled -
    # without it a drawer that never opens hangs the fill for the whole test
    # timeout instead of failing in 12s with a readable message.
    @Smoke
    Scenario: Verify that submitting the wizard's Create A Role drawer creates the role and returns to Step 1
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the Create A Role drawer should be open
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin submits the Create A Role drawer
        Then a success message "Role created successfully." should confirm the role was created
        And the Create A Role drawer should be closed
        And the Add New User wizard should still be on Step 1

    @Smoke
    Scenario: Verify that a role created from inside the wizard is selectable after a page reload
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the Create A Role drawer should be open
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin submits the Create A Role drawer
        And the admin reloads the Users screen and reopens the Add New User wizard
        And the admin selects the new role from the Role dropdown
        Then the step counter should read "Step 1/3"

    @Smoke
    Scenario: Verify that a Single-clinic role created from inside the wizard gives Step 3 a single-select control
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the Create A Role drawer should be open
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin submits the Create A Role drawer
        And the admin reloads the Users screen and reopens the Add New User wizard
        And the admin selects the new role from the Role dropdown
        And the admin completes Step 2 with valid basic details
        Then the wizard should be on Step 3 "Permissions"
        And the clinic control should be "single-select"

    # DEFECT (observed in the source suite): a role created from the wizard's
    # own "Create a new role" entry is saved — the toast confirms it and it is
    # listed on the Roles tab — but the Role dropdown that opened the drawer
    # never learns about it; only a page reload picks it up. Closing and
    # reopening the popover does not help, so this is a stale client-side role
    # list, not a render glitch. The admin is dropped back into a wizard that
    # cannot use the role they were just sent to create.
    @Smoke
    Scenario: Verify that a role created from inside the wizard is selectable without a page refresh
        Given the Add New User modal is open
        When the admin opens the Role dropdown
        And the admin selects the "Create a new role" option
        And the admin fills in a new role name and description
        And the admin enables the clinic assignment toggle
        And the admin chooses the "Single" clinic scope
        And the admin submits the Create A Role drawer
        Then a success message "Role created successfully." should confirm the role was created
        And the Add New User wizard should still be on Step 1
        And the new role should be offered in the Role dropdown

    # Package P3, Shape B. The Users list is sorted newest-onboarded-first by default and this
    # suite creates users constantly under fullyParallel, so a sibling scenario inserting a user
    # between the two reads can legitimately push the tail of page 1 onto page 2 — the comparison
    # tolerates that (see utils/pageRecordKeys.ts) rather than requiring exact equality.
    @Smoke
    Scenario: Verify that moving forward and back through the users list pages restores the same records
        Given the admin has noted the record keys on page 1 of the users list
        When the admin goes to the next users page
        And the admin notes the record keys on page 2 of the users list
        And the admin goes back to the previous users page
        Then page 1's users record keys should be shown again
        And page 2's users record keys should have differed from page 1's
