import { Button } from '../../ui/Button';
import { Badge, Card } from '../../ui/Badge';
export function FilterPanel() {
  return (
    <section data-testid="filters">
      <h2>Filters</h2>
      <Button data-testid="filter-apply">Apply filters</Button>
      <Card>
        <Badge label="3 active" />
      </Card>
    </section>
  );
}
