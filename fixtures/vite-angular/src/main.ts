import '@angular/compiler';
import { Component, ɵsetClassDebugInfo } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';

// JIT with decorators applied by hand, so the fixture needs no decorator transform.
class ButtonComponent {}
Component({ selector: 'ui-button', template: '<button class="btn" data-testid="filter-apply"><ng-content /></button>' })(ButtonComponent);

class CardComponent {}
Component({ selector: 'ui-card', template: '<div class="card" data-testid="card"><ng-content /></div>' })(CardComponent);
// What the Angular CLI's AOT dev build emits for each component; JIT leaves it out.
ɵsetClassDebugInfo(CardComponent, { className: 'CardComponent', filePath: 'src/main.ts', lineNumber: 9 });

class FilterPanelComponent {}
Component({
  selector: 'filter-panel',
  imports: [ButtonComponent, CardComponent],
  template: `<section data-testid="filters">
    <h2>Filters</h2>
    <ui-button>Apply filters</ui-button>
    @if (true) {
      <ui-card><span data-testid="badge">3 active</span></ui-card>
    }
  </section>`,
})(FilterPanelComponent);

class AppComponent {}
Component({ selector: 'app-root', imports: [FilterPanelComponent], template: '<main><filter-panel /></main>' })(AppComponent);

bootstrapApplication(AppComponent);
