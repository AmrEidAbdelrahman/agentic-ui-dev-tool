import { Component } from '@angular/core';
import { FilterPanelComponent } from './filter-panel.component';

@Component({
  selector: 'app-root',
  imports: [FilterPanelComponent],
  template: '<main><filter-panel /></main>',
})
export class AppComponent {}
