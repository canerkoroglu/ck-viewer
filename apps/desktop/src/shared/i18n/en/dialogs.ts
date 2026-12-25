/** Text shown by the main process: native dialogs, consent, update flow, and error reasons passed to the renderer. */
export const dialogs = {
  addFolder: {
    title: 'Add a folder to your library'
  },
  /** Touch ID / password prompt reasons (macOS shows them as “CK Viewer is trying to …”). */
  privacy: {
    unlockReason: 'show hidden photos',
    enableReason: 'turn on the lock for hidden photos',
    disableReason: 'turn off the lock for hidden photos'
  },
  photosLibrary: {
    title: 'Choose an Apple Photos library',
    filter: 'Photos Library'
  },
  trash: {
    message: 'Move {count, plural, one {# file} other {# files}} ({size}) to the Trash?',
    more: '… and {count, number} more',
    detail:
      'Original files and their XMP sidecars are moved to the system Trash and removed from the catalog. Recently Deleted keeps them for 30 days: Put Back restores the files with their ratings, labels, keywords and albums.',
    confirm: 'Move to Trash'
  },
  cache: {
    chooseTitle: 'Choose a folder for the cache',
    chooseMessage: 'A “{folder}” folder is created inside the folder you choose.'
  },
  offline: 'Offline mode is on',
  download: {
    wrongFile: 'The file at {url} is not the expected one (SHA-256 check failed)',
    noAnswer: '{host} did not answer',
    unreachable: '{host} cannot be reached ({code})'
  },
  consent: {
    sendTextCloud: 'Send text to {provider}?',
    sendPhotosCloud: 'Send {count, plural, one {# photo} other {# photos}} to {provider}?',
    sendLocal: 'Send photos to the local provider {provider}?',
    localNote: 'This endpoint is on your computer or local network. You’ll only be asked once for this provider.',
    send: 'Send',
    allowSession: 'Allow text-only requests to {provider} for this session',
    provider: 'Provider: {name} ({locality, select, cloud {cloud} other {local}} · {host})',
    purpose: 'Purpose: {purpose}',
    requests: 'Requests: {count, number}',
    willBeSent: 'Will be sent:',
    notSent: 'Not sent:',
    images: '{count, plural, one {# photo} other {# photos}} as JPEG ≤ {maxEdge} px with all embedded metadata removed',
    egressNote: 'Every request is recorded in Settings › AI Providers › Egress log.',
    neverSent: {
      paths: 'File paths and folder names',
      faces: 'Face crops or face data',
      keys: 'Your catalog or other providers’ API keys'
    },
    errors: {
      expired: 'Consent expired; run the action again',
      scope: 'Consent does not cover this request',
      images: 'Consent does not cover sending images'
    }
  },
  llm: {
    plainHttp: 'Plain HTTP is only allowed for local endpoints',
    timedOut: 'Timed out after {seconds, number} s'
  },
  update: {
    devBuild: 'Available in the installed app only: this is a development build (not packaged), so there is no app bundle to replace.',
    unavailable: 'Install Update from File is not available',
    pickTitle: 'Install CK Viewer Update from File',
    pickMessage: 'Choose the CK Viewer .dmg or .zip file you downloaded.',
    pickFilter: 'CK Viewer update (.dmg, .zip)',
    notInstalled: 'The update was not installed',
    unexpected: 'Something unexpected went wrong: {error}\n\nThe installed app was not changed.',
    prompt: {
      how: 'CK Viewer quits, replaces “{bundle}” with version {next} (the current app goes to the Trash) and opens again. Your library and settings are kept.',
      signed: 'Signed by {signer}\nGatekeeper: {gatekeeper}',
      update: 'Update CK Viewer from {current} to {next}?',
      install: 'Install Update',
      same: 'This file contains CK Viewer {next}, the version you are running. Reinstall it?',
      reinstall: 'Reinstall',
      older: 'This file contains an older version: CK Viewer {next} (you are running {current}). Downgrade?',
      olderNote: 'An older version may not be able to open a library that a newer version has already upgraded.',
      downgrade: 'Downgrade to {version}'
    },
    teamId: 'Team ID {team}',
    errors: {
      plist: "The app''s Info.plist could not be read:\n{output}",
      noBundle: 'CK Viewer is not running from an app bundle.',
      translocated:
        'macOS is running this copy of CK Viewer from a temporary, read-only location (App Translocation, used for apps opened straight from a download). Move CK Viewer to the Applications folder, open it from there and try again.',
      notWritable:
        "CK Viewer can''t replace itself in “{folder}”: your user account can''t write there (the folder may belong to an administrator, or be on a read-only disk). Quit CK Viewer and drag the new version into that folder in the Finder instead (it asks for an administrator''s password when needed).",
      unsigned:
        'This copy of CK Viewer is not signed with a Developer ID (it is an ad-hoc or unsigned build), so there is no developer identity to check an update against. Install the new version by dragging it to the Applications folder instead.',
      noBundleId: 'The bundle identifier of this copy of CK Viewer could not be read.',
      dmgOpen: 'The disk image could not be opened:\n{output}',
      dmgEmpty: 'The disk image has no volume that can be opened.',
      zipExtract: 'The ZIP archive could not be extracted:\n{output}',
      wrongFile: 'Choose the CK Viewer .dmg or .zip file you downloaded (not “{file}”).',
      noApp: 'The file contains no app. Choose the “{name}” .dmg or .zip file you downloaded.',
      manyApps: 'The file contains {count, number} apps ({apps}); expected only “{name}”.',
      otherApp: 'The file contains “{found}”, not “{name}”.',
      signature: 'The app in this file failed the code signature check (it may be damaged or modified):\n{output}',
      noDeveloperId: 'The app in this file is not signed with a Developer ID.',
      otherTeam: 'The app in this file is signed by a different developer (Team ID {team}) than this copy of CK Viewer (Team ID {current}).',
      notApple: 'The app in this file is not signed with an Apple-issued certificate of team {team}.',
      otherBundleId: 'The file contains a different app ({found}), not CK Viewer ({expected}).',
      noBundleIdFound: 'no bundle identifier',
      version: 'The version of the app in this file (“{version}”) could not be read.',
      gatekeeper: 'macOS Gatekeeper rejects the app in this file: {reason}.',
      copy: 'The new version could not be copied next to the installed app:\n{output}',
      copySignature: 'The copied app failed the code signature check:\n{output}'
    },
    /** `spctl --assess` verdicts shown after "Gatekeeper:" or in the rejection message. */
    spctl: {
      accepted: 'accepted',
      unnotarized: 'it is signed with a Developer ID but not notarized by Apple',
      noSignature: 'it has no usable code signature',
      development: 'it is signed for development only, not with a Developer ID',
      untrusted: 'its signature is not trusted',
      rejectedSource: 'rejected ({source})',
      rejectedExit: 'rejected (exit {code})'
    },
    /** Written into the helper script; shown at the next launch when the swap failed. */
    helper: {
      notQuit: 'CK Viewer did not quit, so the update was not installed.',
      trashFailed: 'The current app could not be moved to the Trash, so the update was not installed.',
      kept: 'The new version could not be moved into place; the installed version was kept.',
      inTrash: 'The new version could not be moved into place, and the previous app is in the Trash as {trash}: put it back from the Trash.'
    }
  }
} as const
