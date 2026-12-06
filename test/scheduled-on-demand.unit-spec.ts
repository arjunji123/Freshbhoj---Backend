import { OrdersService } from '../src/modules/customer/orders/orders.service';

describe('on-demand release of scheduled orders', () => {
  const env = process.env.NODE_ENV;
  beforeAll(() => { process.env.NODE_ENV = 'production'; });
  afterAll(() => { process.env.NODE_ENV = env; });

  const make = (run: jest.Mock) => {
    const service = Object.create(OrdersService.prototype);
    Object.assign(service, { lastOnDemandPromotion: 0, promoteDueScheduledOrders: run, logger: { error: jest.fn() } });
    return service as OrdersService;
  };

  it('runs at most once a minute however often order screens poll', async () => {
    const run = jest.fn().mockResolvedValue({});
    const service = make(run);
    await service.promoteDueOnDemand();
    await service.promoteDueOnDemand();
    expect(run).toHaveBeenCalledTimes(1);
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
    await service.promoteDueOnDemand();
    expect(run).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  it('never fails the request it piggybacks on', async () => {
    await expect(make(jest.fn().mockRejectedValue(new Error('db down'))).promoteDueOnDemand()).resolves.toBeUndefined();
  });
});
