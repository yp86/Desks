import {startDesks as start} from '../../server.mjs';

// These fixtures assert the original Korean UI copy regardless of the test host.
export const startDesks=options=>start({windowsUiLanguage:'ko-KR',...options});
