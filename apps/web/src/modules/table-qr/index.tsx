import React from 'react';
import type { ModuleRouteProps } from '../../core/module-types.js';
import { TableOrderingView } from './TableOrderingView.js';
import { TableQrAdminView } from './TableQrAdminView.js';

export default function TableQrModule({
  routePath,
  navigate,
}: ModuleRouteProps): React.ReactElement {
  if (routePath === '/table/qr-admin' || routePath === '/table/qr-admin.html') {
    return <TableQrAdminView navigate={navigate} />;
  }
  return <TableOrderingView navigate={navigate} />;
}
